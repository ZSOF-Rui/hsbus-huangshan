import type { AdapterContext } from "./adapter.ts";
import { bodySnippetOf, UpstreamError } from "./errors.ts";
import { DEFAULT_USER_AGENT } from "./fetch-types.ts";
import type { FetchResponse } from "./fetch-types.ts";
import type { CompanyId } from "./types.ts";

export const DEFAULT_TIMEOUT_MS = 9000;
const DEFAULT_RETRIES = 1;
const RETRY_BACKOFF_MS = 250;

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /** 网络错误/5xx 的重试次数（不含首次） */
  retries?: number;
  /** 透传浏览器/上游要求的 follow */
  redirect?: "follow" | "manual" | "error";
}

function resolveSignal(ctx: AdapterContext, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!ctx.signal) return timeoutSignal;
  // 组合调用方信号与超时信号
  const anyFn = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === "function") return anyFn([ctx.signal, timeoutSignal]);
  return timeoutSignal;
}

function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/** 发请求并返回原始文本；失败统一抛 UpstreamError */
export async function requestText(
  ctx: AdapterContext,
  company: CompanyId,
  url: string,
  options: RequestOptions = {},
): Promise<{ text: string; response: FetchResponse }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? DEFAULT_RETRIES;
  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_USER_AGENT,
    Accept: "*/*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    ...options.headers,
  };

  let lastError: UpstreamError | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response: FetchResponse;
    try {
      response = await ctx.fetch(url, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined ? {} : { body: options.body }),
        redirect: options.redirect ?? "follow",
        signal: resolveSignal(ctx, timeoutMs),
      });
    } catch (cause) {
      const name = (cause as { name?: string } | undefined)?.name;
      lastError = new UpstreamError({
        company,
        url,
        kind: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
        message: name === "TimeoutError" || name === "AbortError" ? "源站请求超时" : "源站网络请求失败",
        cause,
      });
      if (attempt < retries) {
        await sleep(RETRY_BACKOFF_MS * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    if (!response.ok) {
      const snippet = await safeText(response);
      lastError = new UpstreamError({
        company,
        url,
        kind: "http",
        status: response.status,
        message: `源站返回 HTTP ${response.status}`,
        bodySnippet: bodySnippetOf(snippet),
      });
      if (isRetryableStatus(response.status) && attempt < retries) {
        await sleep(RETRY_BACKOFF_MS * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    return { text: await response.text(), response };
  }
  throw lastError ?? new UpstreamError({ company, url, kind: "network", message: "源站请求失败" });
}

export async function getText(
  ctx: AdapterContext,
  company: CompanyId,
  url: string,
  options: RequestOptions = {},
): Promise<string> {
  const { text } = await requestText(ctx, company, url, options);
  return text;
}

export async function getJson<T>(
  ctx: AdapterContext,
  company: CompanyId,
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const text = await getText(ctx, company, url, options);
  return parseJson<T>(company, url, text);
}

export async function postForm<T>(
  ctx: AdapterContext,
  company: CompanyId,
  url: string,
  form: Record<string, string>,
  options: RequestOptions = {},
): Promise<T> {
  const text = await getText(ctx, company, url, {
    ...options,
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      ...options.headers,
    },
    body: new URLSearchParams(form).toString(),
  });
  return parseJson<T>(company, url, text);
}

export function parseJson<T>(company: CompanyId, url: string, text: string): T {
  const clean = stripBom(text).trim();
  if (clean === "") {
    throw new UpstreamError({
      company,
      url,
      kind: "parse",
      message: "源站返回空响应体",
    });
  }
  try {
    return JSON.parse(clean) as T;
  } catch (cause) {
    throw new UpstreamError({
      company,
      url,
      kind: "parse",
      message: "源站响应不是合法 JSON",
      bodySnippet: bodySnippetOf(clean),
      cause,
    });
  }
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function safeText(response: FetchResponse): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
