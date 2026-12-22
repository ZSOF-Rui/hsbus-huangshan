#!/usr/bin/env node
/**
 * 生产用 Node 服务器（云端部署用）—— 一个进程同时提供：
 *   1) 静态前端：`apps/web/dist`（SPA，hash 路由，找不到文件回退 index.html）
 *   2) API 网关：`/api/*`（复用 createApp，与 Cloudflare Workers 完全同一套 handler）
 *
 * 为什么需要它：Cloudflare Workers 的 fetch 只支持标准端口（http=80 / https=443），
 * 而本项目 04（:8048）、07（:280）、08（:50006）都是非标准端口 —— Workers 上必然失败。
 * Node 的 fetch 没有这个限制，所以云端方案 = 任意能跑 Node 的公网服务器。
 *
 * 用法（详见 set-2.md）：
 *   pnpm build:web
 *   PORT=8080 node apps/worker/scripts/server.ts
 *
 * 环境变量：
 *   PORT            监听端口，默认 8080
 *   HOST            监听地址，默认 0.0.0.0
 *   STATIC_DIR      前端产物目录，默认 apps/web/dist
 *   HSBUS_HTTP_PROXY 可选，HTTP 代理（07 祁门在部分 DNS 污染网络需要；云端一般不用）
 *   WEB_ORIGIN      可选，CORS 允许来源；同源部署可不设
 *   API_VERSION     可选，写进 /api/health
 */
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { createApp } from "../src/app.ts";
import { createProxyFetch } from "../../../scripts/http-proxy.ts";

const __dirname = resolve(fileURLToPath(new URL(".", import.meta.url)));

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? "0.0.0.0";
const STATIC_DIR = process.env.STATIC_DIR ? resolve(process.env.STATIC_DIR) : resolve(__dirname, "../../web/dist");
const STATIC_ROOT = STATIC_DIR.endsWith(sep) ? STATIC_DIR : STATIC_DIR + sep;
const PROXY = process.env.HSBUS_HTTP_PROXY?.trim();

// 07 祁门在部分网络需要代理；Node 的 fetch 不读系统代理，这里显式接管 http:// 目标
if (PROXY) {
  const proxyFetch = createProxyFetch(PROXY);
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const target = String(input);
    return target.startsWith("http://") ? proxyFetch(target, init as never) : nativeFetch(input, init);
  }) as typeof globalThis.fetch;
  console.log(`[hsbus-node] proxy: ${PROXY} (http only)`);
}

const app = createApp({
  env: {
    ...(process.env.WEB_ORIGIN ? { WEB_ORIGIN: process.env.WEB_ORIGIN } : {}),
    ...(process.env.API_VERSION ? { API_VERSION: process.env.API_VERSION } : {}),
    ...(process.env.DISABLED_COMPANIES ? { DISABLED_COMPANIES: process.env.DISABLED_COMPANIES } : {}),
  },
});

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function cacheControlFor(pathname: string): string {
  if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (pathname.endsWith(".html") || pathname === "/") return "no-cache";
  return "public, max-age=300";
}

/** 压得动的类型：文本类产物与 JSON 响应（图片/字体本身已压过） */
const COMPRESSIBLE_EXT = new Set([".js", ".mjs", ".css", ".json", ".map", ".txt", ".svg", ".html"]);
/** 小于这个量的响应压了反而多花一次 CPU，不如直接发 */
const MIN_GZIP_BYTES = 1024;

function wantsGzip(req: IncomingMessage): boolean {
  return /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
}

/** 静态文本按 path+mtime 缓存压缩结果：压一次，之后每个请求直接命中 */
const gzStaticCache = new Map<string, { mtimeMs: number; body: Buffer }>();

function gzipStatic(abs: string, mtimeMs: number): Buffer {
  const hit = gzStaticCache.get(abs);
  if (hit && hit.mtimeMs === mtimeMs) return hit.body;
  const body = gzipSync(readFileSync(abs), { level: 6 });
  gzStaticCache.set(abs, { mtimeMs, body });
  return body;
}

interface StaticFile {
  abs: string;
  mtimeMs: number;
}

async function tryStatic(pathname: string): Promise<StaticFile | undefined> {
  const decoded = decodeURIComponent(pathname);
  const abs = resolve(STATIC_ROOT, "." + decoded);
  // 防目录穿越：解析后必须仍在 dist 目录内
  if (abs !== STATIC_ROOT.slice(0, -1) && !abs.startsWith(STATIC_ROOT)) return undefined;
  try {
    const info = await stat(abs);
    return info.isFile() ? { abs, mtimeMs: info.mtimeMs } : undefined;
  } catch {
    return undefined;
  }
}

function sendFile(req: IncomingMessage, res: ServerResponse, file: StaticFile, pathname: string): void {
  const type = MIME[extname(file.abs).toLowerCase()] ?? "application/octet-stream";
  if (req.method === "HEAD") {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": cacheControlFor(pathname), "X-Content-Type-Options": "nosniff" });
    res.end();
    return;
  }
  if (COMPRESSIBLE_EXT.has(extname(file.abs).toLowerCase()) && wantsGzip(req)) {
    const body = gzipStatic(file.abs, file.mtimeMs);
    res.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": cacheControlFor(pathname),
      "Content-Encoding": "gzip",
      "Content-Length": String(body.length),
      "X-Content-Type-Options": "nosniff",
      Vary: "Accept-Encoding",
    });
    res.end(body);
    return;
  }
  createReadStream(file.abs).pipe(res);
}

/** 读原始请求体（不标注返回类型：Buffer<ArrayBuffer> 才是 fetch BodyInit 认的形状） */
async function readRawBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const pathname = new URL(req.url ?? "/", "http://internal").pathname;

  // 1) API：转成标准 Request 交给 createApp（与 Workers 同一个 handler）
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    const method = req.method ?? "GET";
    // GET/HEAD 没有请求体，等它会白等一轮 'end' 事件
    const body = method === "GET" || method === "HEAD" ? undefined : await readRawBody(req);
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
    const request = new Request(new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`), {
      method,
      headers,
      ...(body ? { body } : {}),
    });
    const response = await app(request);
    const outHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    const payload = Buffer.from(await response.arrayBuffer());
    const type = outHeaders["content-type"] ?? "";
    const compressible =
      payload.length >= MIN_GZIP_BYTES &&
      (type.includes("application/json") || type.startsWith("text/")) &&
      wantsGzip(req);
    if (compressible) {
      const compressed = gzipSync(payload, { level: 6 });
      delete outHeaders["content-length"];
      outHeaders["Content-Encoding"] = "gzip";
      outHeaders["Content-Length"] = String(compressed.length);
      const vary = outHeaders["vary"];
      outHeaders.Vary = vary && !/\baccept-encoding\b/i.test(vary) ? `${vary}, Accept-Encoding` : (vary ?? "Accept-Encoding");
      res.writeHead(response.status, outHeaders);
      res.end(compressed);
      return;
    }
    res.writeHead(response.status, outHeaders);
    res.end(payload);
    return;
  }

  // 2) 静态资源（仅 GET/HEAD）
  if (req.method === "GET" || req.method === "HEAD") {
    const file = await tryStatic(pathname);
    if (file) {
      sendFile(req, res, file, pathname);
      return;
    }
    // SPA 回退：非文件请求给 index.html（hash 路由本身不会产生深层路径，但刷新/直链更稳）
    const indexFile = await tryStatic("/index.html");
    if (indexFile) {
      sendFile(req, res, indexFile, "/index.html");
      return;
    }
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("not found");
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error("[hsbus-node] unhandled:", error);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end("internal error");
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[hsbus-node] http://${HOST}:${PORT}  (static: ${STATIC_DIR})`);
  if (!process.env.WEB_ORIGIN) console.log("[hsbus-node] WEB_ORIGIN not set -> same-origin, no CORS needed");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[hsbus-node] ${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
