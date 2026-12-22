import { test } from "node:test";
import assert from "node:assert/strict";

import { MemoryTtlCache } from "../src/cache.ts";
import type { AdapterContext } from "../src/adapter.ts";
import { UpstreamError, bodySnippetOf, redactUrl } from "../src/errors.ts";
import type { FetchInit, FetchLike, FetchResponse } from "../src/fetch-types.ts";
import { getJson, getText, parseJson, postForm, requestText, stripBom } from "../src/http.ts";

function makeCtx(fetchImpl: FetchLike): AdapterContext {
  return { fetch: fetchImpl, now: () => Date.now(), cache: new MemoryTtlCache() };
}

function jsonResponse(body: string, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: () => null },
    text: async () => body,
  };
}

/** 记录调用次数的假 fetch */
function recorder(handler: (url: string, init?: FetchInit) => Promise<FetchResponse>) {
  const calls: Array<{ url: string; init?: FetchInit }> = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return handler(url, init);
  };
  return { impl, calls };
}

test("getJson 解析成功响应", async () => {
  const { impl } = recorder(async () => jsonResponse('{"code":0,"value":[1,2]}'));
  const ctx = makeCtx(impl);
  const json = await getJson<{ code: number; value: number[] }>(ctx, "01", "https://example.test/a");
  assert.equal(json.code, 0);
  assert.deepEqual(json.value, [1, 2]);
});

test("HTTP 5xx 抛 UpstreamError(kind=http) 且重试一次", async () => {
  const { impl, calls } = recorder(async () => jsonResponse("upstream boom", 500));
  const ctx = makeCtx(impl);
  await assert.rejects(getText(ctx, "01", "https://example.test/a"), (error: unknown) => {
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.kind, "http");
    assert.equal(error.status, 500);
    assert.equal(error.company, "01");
    assert.match(error.bodySnippet ?? "", /upstream boom/);
    return true;
  });
  assert.equal(calls.length, 2, "5xx 应重试一次");
});

test("4xx 不重试，直接抛错", async () => {
  const { impl, calls } = recorder(async () => jsonResponse("bad param", 400));
  const ctx = makeCtx(impl);
  await assert.rejects(getText(ctx, "02", "https://example.test/a"), (error: unknown) => {
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.status, 400);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("网络错误归类为 network 且重试", async () => {
  let n = 0;
  const { impl } = recorder(async () => {
    n++;
    if (n === 1) throw new TypeError("fetch failed");
    return jsonResponse("ok");
  });
  const ctx = makeCtx(impl);
  const text = await getText(ctx, "04", "https://example.test/a");
  assert.equal(text, "ok");
  assert.equal(n, 2);
});

test("超时错误归类为 timeout", async () => {
  const timeoutError = Object.assign(new Error("timeout"), { name: "TimeoutError" });
  const { impl } = recorder(async () => {
    throw timeoutError;
  });
  const ctx = makeCtx(impl);
  await assert.rejects(getText(ctx, "05", "https://example.test/a"), (error: unknown) => {
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.kind, "timeout");
    return true;
  });
});

test("空响应体 / 非法 JSON → kind=parse", async () => {
  const ctx = makeCtx(async () => jsonResponse("   "));
  await assert.rejects(getJson(ctx, "01", "https://example.test/a"), (error: unknown) => {
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.kind, "parse");
    return true;
  });

  const ctx2 = makeCtx(async () => jsonResponse("<html>not json</html>"));
  await assert.rejects(getJson(ctx2, "04", "https://example.test/a"), (error: unknown) => {
    assert.ok(error instanceof UpstreamError);
    assert.equal(error.kind, "parse");
    return true;
  });
});

test("postForm 用 urlencoded body 且带 Content-Type", async () => {
  const { impl, calls } = recorder(async () => jsonResponse('{"code":0,"value":"token"}'));
  const ctx = makeCtx(impl);
  const json = await postForm<{ value: string }>(ctx, "01", "https://example.test/login", {
    userName: "demo-user",
    domainCode: "hsgj",
  });
  assert.equal(json.value, "token");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.match(calls[0]?.init?.headers?.["Content-Type"] ?? "", /application\/x-www-form-urlencoded/);
  assert.equal(calls[0]?.init?.body, "userName=demo-user&domainCode=hsgj");
});

test("requestText 返回原始文本（04/08 的 JS 字面量依赖它）", async () => {
  const { impl } = recorder(async () => jsonResponse('[{"lon":118.3,"lat":29.7,"sxx":1,"busCode":"A1"}]'));
  const ctx = makeCtx(impl);
  const { text } = await requestText(ctx, "04", "https://example.test/buslist");
  assert.match(text, /busCode/);
});

test("stripBom / parseJson / 错误工具函数", () => {
  assert.equal(stripBom("\uFEFF{}"), "{}");
  assert.deepEqual(parseJson<{ a: number }>("01", "https://x", '{"a":1}'), { a: 1 });
  assert.equal(redactUrl("https://x/a?token=secret&lineId=1").includes("secret"), false);
  assert.ok(bodySnippetOf("a".repeat(400)).length <= 301);
});
