/**
 * 网关装配：createApp(deps) 返回一个纯 `(Request) => Promise<Response>` 函数。
 *
 * 设计要点（为什么）：
 * 1. 依赖全部注入（registry/cache/fetch/now），单测用假 adapter 即可离线跑；
 * 2. 每次请求构造 AdapterContext，把请求级超时 signal 传下去，适配器内部单请求再各自限时；
 * 3. 所有出口（成功/失败/404/405/OPTIONS）都走 response.ts，保证信封 + 头部一致；
 * 4. 未知异常兜底 INTERNAL，绝不把上游 body、URL query、堆栈透给前端（只进日志）。
 */

import {
  MemoryTtlCache,
  NotFoundError,
  UpstreamError,
  createRegistry,
  globalFetch,
} from "@hsbus/core";
import type { AdapterRegistry, CompanyId, FetchLike, TtlCache } from "@hsbus/core";
import { createMemoLoader } from "./cache.ts";
import { DISABLED_REASON, parseDisabledCompanies } from "./company-view.ts";
import type { RequestContext, ResolvedEnv } from "./context.ts";
import { MethodNotAllowedError, withDeadline } from "./errors.ts";
import {
  CACHE_CONTROL,
  buildMeta,
  jsonResponse,
  logUpstreamError as writeUpstreamErrorLog,
  mapError,
  preflightResponse,
} from "./response.ts";
import type { LogFn } from "./response.ts";
import { isApiPath, matchRoute, normalizePathname } from "./router.ts";

/** 请求级总预算：适配器单请求 9s，这里再兜一层，超时映射 504 TIMEOUT */
export const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;
/**
 * /api/health?deep=1 的单家探测预算：10s。
 * 低于 12s 请求总预算；deep 是并发探测，单家 10s 不会叠加成总超时。
 * 实测依据：07 源站偶发很慢（同一接口首次 7.98s、第二次 0.55s），04 经代理 3.4~3.8s，
 * 5s/8s 都会在冷启动时擦边；10s 给足余量，避免把源站慢误报成网关故障。
 */
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export interface AppEnv {
  WEB_ORIGIN?: string;
  API_VERSION?: string;
  /** 逗号分隔的禁用源（如 "04,07,08"）：Workers 上非标准端口的源用这个关掉 */
  DISABLED_COMPANIES?: string;
}

export interface AppDeps {
  /** 默认 createRegistry()（6 家 live 源）；测试注入假 registry */
  registry?: AdapterRegistry;
  /** 默认 new MemoryTtlCache()；测试可注入计数/固定时钟实现 */
  cache?: TtlCache;
  now?: () => number;
  fetchImpl?: FetchLike;
  /** 默认 env.API_VERSION 或 "0.1.0" */
  version?: string;
  env?: AppEnv;
  /** 日志出口，默认 console.error(JSON 行) */
  logger?: LogFn;
  /** 请求级超时毫秒（默认 12000），测试可调小以验证 504 */
  timeoutMs?: number;
  /** health 深度探测单家超时毫秒（默认 10000） */
  probeTimeoutMs?: number;
  /** 直接指定禁用的源（默认从 env.DISABLED_COMPANIES 解析；测试用） */
  disabledCompanies?: Iterable<CompanyId>;
}

export type AppHandler = (request: Request) => Promise<Response>;

/** 建 registry 时剔除被禁用的源：请求会直接 404，不会白打一次上游 */
function buildRegistry(disabled: ReadonlySet<CompanyId>): AdapterRegistry {
  const registry = createRegistry();
  for (const id of disabled) registry.delete(id);
  return registry;
}

export function createApp(deps: AppDeps = {}): AppHandler {
  const env: ResolvedEnv = deps.env ?? {};
  const webOrigin = env.WEB_ORIGIN;
  const now = deps.now ?? (() => Date.now());
  const fetchImpl = deps.fetchImpl ?? globalFetch;
  const cache = deps.cache ?? new MemoryTtlCache({ now });
  const disabledCompanies = new Set<CompanyId>(
    deps.disabledCompanies ?? parseDisabledCompanies(env.DISABLED_COMPANIES),
  );
  const registry = deps.registry ?? buildRegistry(disabledCompanies);
  const version = deps.version ?? env.API_VERSION ?? "0.1.0";
  const logger: LogFn = deps.logger ?? ((line: string) => { console.error(line); });
  const requestTimeoutMs = deps.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const probeTimeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const memo = createMemoLoader(cache);

  return async function app(request: Request): Promise<Response> {
    const startedAt = now();
    const url = new URL(request.url);
    const path = normalizePathname(url.pathname);

    // 预检直接 204，不消耗任何上游预算
    if (request.method === "OPTIONS") return preflightResponse(webOrigin, request);

    const buildErrorResponse = (cause: unknown): Response => {
      const { status, error } = mapError(cause);
      return jsonResponse(webOrigin, request, CACHE_CONTROL.error, status, {
        ok: false,
        error,
        meta: buildMeta({ now, startedAt }),
      });
    };

    if (request.method !== "GET") {
      // /api/* 下非 GET → 405；其他路径本来就是未知资源 → 404
      return isApiPath(path)
        ? buildErrorResponse(
            new MethodNotAllowedError(`不支持的 HTTP 方法 ${request.method}，本网关只提供 GET/OPTIONS`),
          )
        : buildErrorResponse(new NotFoundError("NOT_FOUND", `未知路径 ${path}`));
    }

    const route = matchRoute(path);
    if (!route) {
      return buildErrorResponse(new NotFoundError("NOT_FOUND", `未知接口 ${path}`));
    }

    // 请求级超时信号：adapter 透传给 fetch；withDeadline 保证即使适配器忽略它也能按时 504
    const signal = AbortSignal.timeout(requestTimeoutMs);
    const rc: RequestContext = {
      request,
      url,
      registry,
      cache,
      now,
      startedAt,
      version,
      env,
      fetchImpl,
      signal,
      probeTimeoutMs,
      memo,
      disabledCompanies,
      disabledReason: DISABLED_REASON,
      log(event: string, data?: Record<string, unknown>): void {
        logger(JSON.stringify({ event, ...(data ?? {}) }));
      },
      logUpstreamError(cause: unknown, extra?: Record<string, unknown>): void {
        if (cause instanceof UpstreamError) {
          writeUpstreamErrorLog(logger, cause, extra);
          return;
        }
        const { error } = mapError(cause);
        logger(
          JSON.stringify({
            event: "upstream_error",
            code: error.code,
            message: error.message,
            ...(extra ?? {}),
          }),
        );
      },
      adapterContext(options: { signal?: AbortSignal } = {}): {
        fetch: FetchLike;
        now: () => number;
        cache: TtlCache;
        signal: AbortSignal;
        log: (event: string, data?: Record<string, unknown>) => void;
      } {
        return {
          fetch: fetchImpl,
          now,
          cache,
          signal: options.signal ?? signal,
          // 适配器日志统一加 adapter: 前缀，便于和网关日志区分
          log: (event: string, data?: Record<string, unknown>): void => {
            logger(JSON.stringify({ event: `adapter:${event}`, ...(data ?? {}) }));
          },
        };
      },
    };

    try {
      const result = await withDeadline(
        route.handler(rc, url.searchParams),
        signal,
        `请求处理超时（超过 ${requestTimeoutMs}ms）`,
      );
      return jsonResponse(webOrigin, request, result.cacheControl ?? route.cacheControl, 200, {
        ok: true,
        data: result.data,
        meta: buildMeta({ now, startedAt, cached: result.cached, partial: result.partial }),
      });
    } catch (cause) {
      if (cause instanceof UpstreamError) {
        writeUpstreamErrorLog(logger, cause);
      } else {
        // 4xx 是客户端用法问题，不必刷日志；5xx 一定记下来
        const { status, error } = mapError(cause);
        if (status >= 500) {
          rc.log("internal_error", {
            status,
            code: error.code,
            name: cause instanceof Error ? cause.name : typeof cause,
            message: cause instanceof Error ? cause.message : String(cause),
          });
        }
      }
      return buildErrorResponse(cause);
    }
  };
}
