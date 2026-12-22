/**
 * 统一响应信封、CORS、Cache-Control 与错误映射。
 *
 * 为什么集中在这里：所有路由（含 404/405/OPTIONS/异常）必须带同一套响应头，
 * 前端与 CDN 只认这一份规则；分散到各 handler 迟早会漏。
 */

import {
  BadRequestError,
  NotFoundError,
  redactUrl,
  UpstreamError,
} from "@hsbus/core";
import type { ApiError, ApiMeta } from "@hsbus/core";
import { RequestTimeoutError, UnsupportedError, MethodNotAllowedError } from "./errors.ts";
import type { PartialFailure } from "./types.ts";

/** 日志出口：默认 console.error(JSON 行)，测试可注入收集器 */
export type LogFn = (line: string) => void;

/**
 * 缓存头。硬约束：max-age ≤ 内核 TTL（cache.ts 的 TTL），
 * 否则浏览器/CDN 会比网关内存缓存更旧，用户会看到过期车辆位置。
 */
export const CACHE_CONTROL = {
  /** 健康检查永远实时 */
  health: "no-store",
  /** companies / lines / line：内核 TTL 3600s */
  staticData: "public, max-age=300, stale-while-revalidate=600",
  /** realtime：内核 TTL vehicles=8s，这里取 5s */
  realtime: "public, max-age=5, stale-while-revalidate=10",
  /** station：内核 TTL arrivals=15s，这里取 10s */
  station: "public, max-age=10, stale-while-revalidate=20",
  /** search：内核 TTL stationSearch=300s */
  search: "public, max-age=300, stale-while-revalidate=600",
  /** 错误响应不缓存 */
  error: "no-store",
} as const;

const CORS_ALLOW_METHODS = "GET,OPTIONS";
const CORS_ALLOW_HEADERS = "Content-Type";
const CORS_MAX_AGE = "86400";

/**
 * 计算 CORS 头。
 * WEB_ORIGIN 支持逗号分隔多来源：命中请求 Origin 就回显（并加 Vary: Origin），
 * 否则回第一个（浏览器自然拦截）；"*"/未配置时不做限制，方便本地开发与 vite 反代。
 */
export function buildCorsHeaders(webOrigin: string | undefined, request: Request): Headers {
  const headers = new Headers();
  const configured = (webOrigin ?? "*").trim();
  let allowOrigin = "*";

  if (configured !== "" && configured !== "*") {
    const allowed = configured
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
    const requestOrigin = request.headers.get("origin");
    if (allowed.length > 1 && requestOrigin && allowed.includes(requestOrigin)) {
      allowOrigin = requestOrigin;
    } else {
      allowOrigin = allowed[0] ?? "*";
    }
    // 多来源时响应随 Origin 变化，必须告诉 CDN/浏览器
    if (allowed.length > 1) headers.set("Vary", "Origin");
  }

  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  headers.set("Access-Control-Max-Age", CORS_MAX_AGE);
  return headers;
}

/** OPTIONS 预检：204 无 body，直接放行 */
export function preflightResponse(webOrigin: string | undefined, request: Request): Response {
  const headers = buildCorsHeaders(webOrigin, request);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 204, headers });
}

/** 统一 JSON 响应；所有出口都走这里，保证 CORS/Cache-Control/Content-Type 一致 */
export function jsonResponse(
  webOrigin: string | undefined,
  request: Request,
  cacheControl: string,
  status: number,
  body: unknown,
): Response {
  const headers = buildCorsHeaders(webOrigin, request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", cacheControl);
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), { status, headers });
}

export interface BuildMetaInput {
  now: () => number;
  startedAt: number;
  cached?: boolean;
  partial?: PartialFailure[];
}

/** meta 统一由这里生成，避免各路由漏字段或格式不一致 */
export function buildMeta(input: BuildMetaInput): ApiMeta {
  const at = input.now();
  const meta: ApiMeta = {
    fetchedAt: new Date(at).toISOString(),
    durationMs: Math.max(0, Math.round(at - input.startedAt)),
  };
  if (input.cached) meta.cached = true;
  if (input.partial && input.partial.length > 0) meta.partial = input.partial;
  return meta;
}

export interface MappedError {
  status: number;
  error: ApiError;
}

function isAbortLike(cause: unknown): boolean {
  const name = (cause as { name?: string } | null | undefined)?.name;
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * 异常 → HTTP 状态 + ApiError。
 *
 * 注意：绝不把上游原始 body 或完整 URL（可能带 token/内网 IP）放进 error，
 * UpstreamError.message 本身已经是适配器写好的中性描述，bodySnippet/url 只进日志。
 */
export function mapError(cause: unknown): MappedError {
  if (cause instanceof UpstreamError) {
    if (cause.kind === "timeout") {
      return {
        status: 504,
        error: {
          code: "TIMEOUT",
          message: `源站请求超时（${cause.company}）`,
          company: cause.company,
          upstreamKind: cause.kind,
        },
      };
    }
    return {
      status: 502,
      error: {
        code: "UPSTREAM",
        message: cause.message,
        company: cause.company,
        upstreamKind: cause.kind,
        ...(cause.status === undefined ? {} : { upstreamStatus: cause.status }),
      },
    };
  }

  if (cause instanceof RequestTimeoutError) {
    return { status: 504, error: { code: "TIMEOUT", message: cause.message } };
  }

  if (cause instanceof MethodNotAllowedError) {
    // 405 语义；错误码沿用 BAD_REQUEST（契约枚举里没有 METHOD_NOT_ALLOWED）
    return { status: 405, error: { code: "BAD_REQUEST", message: cause.message } };
  }

  if (cause instanceof UnsupportedError) {
    return { status: cause.httpStatus, error: { code: "UNSUPPORTED", message: cause.message } };
  }

  if (cause instanceof BadRequestError) {
    return { status: 400, error: { code: "BAD_REQUEST", message: cause.message } };
  }

  if (cause instanceof NotFoundError) {
    return { status: 404, error: { code: "NOT_FOUND", message: cause.message } };
  }

  if (isAbortLike(cause)) {
    return { status: 504, error: { code: "TIMEOUT", message: "请求超时" } };
  }

  // 兜底：未知异常只回笼统信息，堆栈留日志，避免泄露内部结构
  return { status: 500, error: { code: "INTERNAL", message: "服务内部错误" } };
}

/** 上游失败的统一日志：event=upstream_error，URL 经 redactUrl 去掉敏感 query */
export function logUpstreamError(logger: LogFn, cause: UpstreamError, extra?: Record<string, unknown>): void {
  logger(
    JSON.stringify({
      event: "upstream_error",
      company: cause.company,
      kind: cause.kind,
      status: cause.status ?? null,
      url: redactUrl(cause.url),
      message: cause.message,
      ...(extra ?? {}),
    }),
  );
}

