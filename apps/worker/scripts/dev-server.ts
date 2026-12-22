/**
 * 本地开发服务器（node:http）。
 *
 * 为什么不用 wrangler dev：Workers 运行时隔离、启动慢，本地联调只需要
 * 把 Node 的 req 转成标准 Request、把 Response 写回即可；内存缓存行为与线上一致。
 * 前端（vite）通过反代访问，不需要 CORS —— 但网关本身仍按 WEB_ORIGIN 发头。
 *
 * 用法：
 *   node apps/worker/scripts/dev-server.ts
 *   PORT=8788 node apps/worker/scripts/dev-server.ts
 *
 * 走系统代理（本地必需：07 祁门域名被运营商 DNS 污染，且 Node fetch 不读 Windows 系统代理）：
 *   $env:HSBUS_HTTP_PROXY="http://127.0.0.1:7890"; pnpm dev:api
 *   # 只有 http:// 目标走代理（absolute-form），https:// 目标直连；线上 Worker 不读该变量。
 */

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import type { FetchLike } from "@hsbus/core";
import { createApp } from "../src/app.ts";
import { createProxyFetch } from "../../../scripts/http-proxy.ts";

const DEFAULT_PORT = 8787;
const DEFAULT_LISTEN_HOST = "127.0.0.1";

const port = Number(process.env.PORT ?? DEFAULT_PORT) || DEFAULT_PORT;
const proxyUrl = process.env.HSBUS_HTTP_PROXY?.trim();

if (proxyUrl) {
  // 网关的默认 fetchImpl 是 core 的 globalFetch（调用时才读 globalThis.fetch），
  // 因此替换全局 fetch 即可让所有适配器请求走代理，无需改动 app 的注入契约。
  // 线上 Worker 没有这个分支，行为不受影响。
  //
  // 注意必须自己分流协议：createProxyFetch 的「非代理目标」分支会回调 globalThis.fetch，
  // 而这里正好把 globalThis.fetch 替换成了它自己，直接赋值会让 https 请求自递归。
  // 所以先抓一份覆盖前的原生 fetch，https 目标走原生、http 目标走代理。
  const nativeFetch = globalThis.fetch.bind(globalThis) as unknown as FetchLike;
  const proxyFetch = createProxyFetch(proxyUrl);
  const proxiedFetch: FetchLike = (input, init) =>
    new URL(input).protocol === "http:" ? proxyFetch(input, init) : nativeFetch(input, init);
  (globalThis as unknown as { fetch: FetchLike }).fetch = proxiedFetch;
}

// 把本地环境变量透传给网关（与 Workers 的 [vars] 对齐，便于本地验证云端配置）
const app = createApp({
  env: {
    ...(process.env.WEB_ORIGIN ? { WEB_ORIGIN: process.env.WEB_ORIGIN } : {}),
    ...(process.env.API_VERSION ? { API_VERSION: process.env.API_VERSION } : {}),
    ...(process.env.DISABLED_COMPANIES ? { DISABLED_COMPANIES: process.env.DISABLED_COMPANIES } : {}),
  },
});

function headerRecord(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

function toRequest(req: IncomingMessage): Request {
  // Node 的 Request 构造要求绝对 URL；优先用 Host 头，退化到本机地址
  const host = req.headers.host ?? `127.0.0.1:${port}`;
  const url = new URL(req.url ?? "/", `http://${host}`);
  // 网关只提供 GET/OPTIONS，不读 body；其他方法由网关回 405，无需在这里缓冲请求体
  return new Request(url, { method: req.method ?? "GET", headers: headerRecord(req) });
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });
  if (response.status === 204 || response.status === 304) {
    res.end();
    return;
  }
  const body = Buffer.from(await response.arrayBuffer());
  res.setHeader("Content-Length", String(body.byteLength));
  res.end(body);
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      const response = await app(toRequest(req));
      await writeResponse(res, response);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      console.error(JSON.stringify({ event: "dev_server_error", message }));
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: { code: "INTERNAL", message: "本地开发服务器内部错误" } }));
    }
  })();
});

server.on("error", (cause: NodeJS.ErrnoException) => {
  const hint = cause.code === "EADDRINUSE" ? `端口 ${port} 已被占用，可用 PORT=<其他端口> 覆盖` : cause.message;
  console.error(JSON.stringify({ event: "dev_server_listen_error", message: hint }));
  process.exitCode = 1;
});

server.listen(port, DEFAULT_LISTEN_HOST, () => {
  console.log(`[hsbus-api] http://127.0.0.1:${port}`);
  if (proxyUrl) console.log(`[hsbus-api] proxy: ${proxyUrl}`);
});
