/** 单次请求的上下文：handler 通过它拿注入依赖，不再碰全局对象（便于单测） */

import type {
  AdapterContext,
  AdapterRegistry,
  CompanyId,
  FetchLike,
  TtlCache,
} from "@hsbus/core";
import type { MemoLoader } from "./cache.ts";

/** 运行环境变量（Workers 的 [vars] / 本地 env） */
export interface ResolvedEnv {
  WEB_ORIGIN?: string;
  API_VERSION?: string;
  /** 逗号分隔的禁用源，如 "04,07,08"（Workers 端口限制时用；Node 部署不要设） */
  DISABLED_COMPANIES?: string;
}

export interface RequestContext {
  request: Request;
  url: URL;
  registry: AdapterRegistry;
  cache: TtlCache;
  now: () => number;
  startedAt: number;
  version: string;
  env: ResolvedEnv;
  fetchImpl: FetchLike;
  /** 请求级总超时信号（默认 12s）；适配器应把它透传给 fetch */
  signal: AbortSignal;
  /** health?deep=1 单家探测的超时（默认 10s，低于 12s 请求总预算） */
  probeTimeoutMs: number;
  /** 缓存+单飞加载器 */
  memo: MemoLoader;
  /** 被禁用（不在本环境提供）的源 */
  disabledCompanies: ReadonlySet<CompanyId>;
  /** 被禁用时展示给用户的原因 */
  disabledReason: string;
  /** 写 JSON 行日志（默认 console.error） */
  log(event: string, data?: Record<string, unknown>): void;
  /** 上游失败专用日志（event=upstream_error，已做 token 脱敏） */
  logUpstreamError(cause: unknown, extra?: Record<string, unknown>): void;
  /** 构造 adapter 依赖；health 探测传入独立短超时 signal */
  adapterContext(options?: { signal?: AbortSignal }): AdapterContext;
}
