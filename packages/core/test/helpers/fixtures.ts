/**
 * 单测辅助：按 URL 匹配返回 fixtures 真实抓包内容的假 fetch + 固定时钟的 AdapterContext。
 *
 * 为什么不 mock 适配器内部：契约要求「用真实解析逻辑跑真实响应」，只有 fetch 被替换，
 * 这样 URLs、鉴权头、参数编码、HTML/JSON 解析、坐标转换全部走生产代码。
 */

import { readFileSync } from "node:fs";

import type { AdapterContext } from "../../src/adapter.ts";
import { MemoryTtlCache } from "../../src/cache.ts";
import type { FetchInit, FetchLike, FetchResponse } from "../../src/fetch-types.ts";

/** fixtures 相对仓库根；从 packages/core/test/helpers/ 回到仓库根是 4 级 */
export function fixtureUrl(relativePath: string): URL {
  return new URL(`../../../../${relativePath}`, import.meta.url);
}

/** 读取 fixture 原文（UTF-8；Node 直接读原始字节，不经过控制台编码） */
export function readFixture(relativePath: string): string {
  return readFileSync(fixtureUrl(relativePath), "utf8");
}

export interface FixtureReply {
  status?: number;
  /** 直接给响应体（合成数据/错误报文用） */
  body?: string;
  /** 从 fixtures 读文件（相对仓库根，如 "fixtures/01/00_login.json"） */
  file?: string;
  headers?: Record<string, string>;
}

export interface FixtureRoute {
  /** 调试用名字（fetch 未命中时可读） */
  name?: string;
  match: RegExp | ((url: string) => boolean);
  reply: FixtureReply | ((url: string) => FixtureReply);
}

export interface FixtureFetch {
  fetch: FetchLike;
  calls: Array<{ url: string; init?: FetchInit }>;
  /** 命中某段 URL 的请求次数（字符串=includes，正则=test） */
  count(pattern: string | RegExp): number;
  /** 命中某段 URL 的全部请求 URL */
  urls(pattern?: string | RegExp): string[];
}

function matches(pattern: string | RegExp | ((url: string) => boolean), url: string): boolean {
  if (typeof pattern === "function") return pattern(url);
  if (typeof pattern === "string") return url.includes(pattern);
  return pattern.test(url);
}

function isMatch(route: FixtureRoute, url: string): boolean {
  return matches(route.match, url);
}

/** 构造假 fetch：未命中的 URL 直接抛错（测试立刻暴露漏配 route，而不是静默 500） */
export function createFixtureFetch(routes: FixtureRoute[]): FixtureFetch {
  const calls: Array<{ url: string; init?: FetchInit }> = [];

  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, ...(init === undefined ? {} : { init }) });
    const route = routes.find((item) => isMatch(item, url));
    if (!route) {
      throw new Error(`[fixture-fetch] 未匹配到 URL：${url}`);
    }
    const reply = typeof route.reply === "function" ? route.reply(url) : route.reply;
    const body = reply.body !== undefined ? reply.body : reply.file !== undefined ? readFixture(reply.file) : "";
    const status = reply.status ?? 200;
    const headers = reply.headers ?? {};
    const response: FetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 200 ? "OK" : `HTTP ${status}`,
      headers: {
        get(name: string): string | null {
          return headers[name.toLowerCase()] ?? null;
        },
      },
      text: async () => body,
    };
    return response;
  };

  const urls = (pattern?: string | RegExp): string[] => {
    const list = pattern === undefined ? calls.map((call) => call.url) : calls.filter((call) => matches(pattern, call.url)).map((call) => call.url);
    return list;
  };

  return {
    fetch,
    calls,
    count: (pattern) => urls(pattern).length,
    urls,
  };
}

export interface TestContextOptions {
  /** 固定时钟（默认 2026-10-20 23:30 东八区，深夜场景） */
  nowMs?: number;
  cache?: MemoryTtlCache;
}

const DEFAULT_NOW = Date.parse("2026-10-20T23:30:00+08:00");

/** 真实 MemoryTtlCache + 固定 now（TTL 行为真实、时间可控） */
export function createTestContext(fixtureFetch: FixtureFetch, options: TestContextOptions = {}): AdapterContext {
  const nowMs = options.nowMs ?? DEFAULT_NOW;
  const cache = options.cache ?? new MemoryTtlCache({ now: () => nowMs });
  return {
    fetch: fixtureFetch.fetch,
    now: () => nowMs,
    cache,
  };
}

/** 合成 JSON 响应体（白天字段/错误报文单测用） */
export function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}
