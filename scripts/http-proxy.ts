#!/usr/bin/env node
/// 开发用：让 Node 的 fetch 走系统 HTTP 代理（本机 Clash 127.0.0.1:7890 这类）。
///
/// 背景：Node 的 fetch 默认不读 Windows 系统代理设置；07 祁门域名在部分网络被 DNS 污染，
/// 必须经代理才能解析/访问。这个适配器只实现 **http:// 目标** 的普通代理转发（absolute-form），
/// https:// 目标直接走直连（本项目 https 源站 01/08 都能直连）。
///
/// 会跟随 301/302/303/307/308 重定向（恒宇 04/08 的 goToLinePage 依赖 302 → LinePageStyle.jsp，
/// 如果代理层不跟随会直接拿到 302 而报错）。
///
/// 仅用于 scripts/probe-live.ts、apps/worker/scripts/dev-server.ts 这类本地验证，不进入 worker 生产代码。
import http from "node:http";

import type { FetchLike, FetchResponse } from "@hsbus/core";

export interface ProxyFetchOptions {
  /** 只对这些 host 走代理；不传则所有 http:// 目标都走代理 */
  hosts?: string[];
  /** 单请求超时（毫秒） */
  timeoutMs?: number;
  /** 最大重定向次数 */
  maxRedirects?: number;
}

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/**
 * 模块加载时先抓住「原生 fetch」的引用。
 * 因为 dev-server 这类用法会把 globalThis.fetch 换成 proxyFetch，
 * 如果非代理分支还在调用 globalThis.fetch，就会自己调自己（无限递归）。
 */
const nativeFetch: FetchLike = (globalThis as unknown as { fetch: FetchLike }).fetch.bind(globalThis);

export function createProxyFetch(proxyUrl: string, options: ProxyFetchOptions = {}): FetchLike {
  const proxy = new URL(proxyUrl);
  const hosts = options.hosts ? new Set(options.hosts) : undefined;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxRedirects = options.maxRedirects ?? 5;

  return async (input, init) => {
    let target = new URL(input);
    if (target.protocol !== "http:" || (hosts && !hosts.has(target.hostname))) {
      return nativeFetch(input, init);
    }

    let method = (init?.method ?? "GET").toUpperCase();
    let body = init?.body;
    const baseHeaders: Record<string, string> = { ...(init?.headers ?? {}) };

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await proxyRequest(proxy, target, method, baseHeaders, body, timeoutMs);
      const location = response.headers?.get("location");
      if (!REDIRECT_STATUS.has(response.status) || !location) return response;

      // 303（以及历史 301/302 的 POST）按 GET 重新请求；307/308 保持方法与 body
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== "GET")) {
        method = "GET";
        body = undefined;
        delete baseHeaders["Content-Length"];
        delete baseHeaders["content-length"];
      }
      target = new URL(location, target);
      // 跨主机重定向时不带 Cookie（浏览器语义），同主机保留
      if (!location.startsWith("/") && !location.startsWith("http")) break;
    }
    throw new Error(`too many redirects: ${target.toString()}`);
  };
}

function proxyRequest(
  proxy: URL,
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
): Promise<FetchResponse> {
  return new Promise((resolve, reject) => {
    const merged: Record<string, string> = {
      Host: target.host,
      ...headers,
    };
    if (body && !("Content-Length" in merged) && !("content-length" in merged)) {
      merged["Content-Length"] = String(Buffer.byteLength(body));
    }
    const request = http.request(
      {
        host: proxy.hostname,
        port: Number(proxy.port || 8080),
        method,
        path: target.toString(),
        headers: merged,
        timeout: timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const status = response.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            statusText: response.statusMessage ?? "",
            headers: {
              get: (name: string) => {
                const value = response.headers[name.toLowerCase()];
                if (Array.isArray(value)) return value.join(", ");
                return value ?? null;
              },
            },
            text: async () => text,
          });
        });
      },
    );

    request.on("timeout", () => {
      request.destroy(new Error(`proxy request timeout after ${timeoutMs}ms: ${target.host}`));
    });
    request.on("error", reject);
    if (body) request.write(body);
    request.end();
  });
}
