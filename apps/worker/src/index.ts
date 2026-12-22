/**
 * Cloudflare Workers 入口。
 *
 * 注意：同一 isolate 内必须复用同一个 app 实例，否则每次请求都会 new MemoryTtlCache，
 * 内核缓存与单飞合并全部失效（等于每次请求都打源站）。
 * 由于 [vars] 可能因环境不同而变化，这里按 env 的配置组合缓存 app 实例。
 */

import { createApp } from "./app.ts";
import type { AppEnv, AppHandler } from "./app.ts";

/**
 * Workers ExecutionContext 的最小结构。
 * 项目刻意不装 @cloudflare/workers-types（会与 DOM lib 冲突），只需声明用到的成员。
 */
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface Env extends AppEnv {}

interface WorkerModule {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
}

let cached: { key: string; app: AppHandler } | undefined;

function appFor(env: Env): AppHandler {
  const key = `${env.API_VERSION ?? ""}|${env.WEB_ORIGIN ?? ""}|${env.DISABLED_COMPANIES ?? ""}`;
  if (!cached || cached.key !== key) {
    cached = { key, app: createApp({ env }) };
  }
  return cached.app;
}

const worker: WorkerModule = {
  fetch(request: Request, env: Env): Promise<Response> {
    return appFor(env ?? {})(request);
  },
};

export default worker;
