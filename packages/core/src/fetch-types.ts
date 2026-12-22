/**
 * 与运行环境无关的最小 fetch 类型。
 *
 * 刻意不依赖 DOM lib 的 Request/Response / @cloudflare/workers-types：
 * - Node 24、Cloudflare Workers 都提供符合该结构的内置 fetch
 * - 单测可注入「读 fixture 的假 fetch」，不需要网络
 */

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  redirect?: "follow" | "manual" | "error";
  signal?: AbortSignal;
}

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText?: string;
  readonly headers?: { get(name: string): string | null };
  text(): Promise<string>;
}

export type FetchLike = (input: string, init?: FetchInit) => Promise<FetchResponse>;

/** 默认 UA：带上项目标识，便于源站识别流量来源，不伪装浏览器身份 */
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/120.0 Safari/537.36 hsbus-aggregator/0.1 (+personal-research; contact: local)";

export const globalFetch: FetchLike = (input, init) =>
  (globalThis as unknown as { fetch: FetchLike }).fetch(input, init);
