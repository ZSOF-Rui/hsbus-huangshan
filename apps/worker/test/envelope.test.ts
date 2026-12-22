import test from "node:test";
import assert from "node:assert/strict";
import type { HealthData } from "@hsbus/core";
import {
  FIXED_ISO,
  assertMetaShape,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";
import type { HealthDataWithProbe } from "../src/types.ts";

test("OPTIONS 预检：204 + CORS 头，无 body", async () => {
  const app = makeApp({ adapters: [] });
  const response = await app(new Request("http://gateway.test/api/health", { method: "OPTIONS" }));

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET,OPTIONS");
  assert.equal(response.headers.get("access-control-allow-headers"), "Content-Type");
  assert.equal(response.headers.get("access-control-max-age"), "86400");
  assert.equal(response.headers.get("content-type"), null);
  assert.equal(await response.text(), "");
});

test("GET 未知 /api/* → 404 NOT_FOUND；非 /api 路径同样 404", async () => {
  const app = makeApp({ adapters: [] });

  const unknownApi = await call(app, "/api/nope");
  assert.equal(unknownApi.response.status, 404);
  assert.equal(errorOf(unknownApi.body).code, "NOT_FOUND");
  assert.equal(unknownApi.response.headers.get("cache-control"), "no-store");

  const root = await call(app, "/");
  assert.equal(root.response.status, 404);
  assert.equal(errorOf(root.body).code, "NOT_FOUND");

  const bareApi = await call(app, "/api");
  assert.equal(bareApi.response.status, 404);
});

test("非 GET（除 OPTIONS）→ 405；非 /api 路径的非 GET → 404", async () => {
  const app = makeApp({ adapters: [] });

  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const res = await app(new Request("http://gateway.test/api/health", { method }));
    assert.equal(res.status, 405, `${method} 应回 405`);
    const body = (await res.json()) as { ok: boolean; error: { code: string; message: string } };
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "BAD_REQUEST");
    assert.match(body.error.message, /GET/);
  }

  const postUnknownApi = await app(new Request("http://gateway.test/api/nope", { method: "POST" }));
  assert.equal(postUnknownApi.status, 405);

  const postNonApi = await app(new Request("http://gateway.test/health", { method: "POST" }));
  assert.equal(postNonApi.status, 404);
});

test("路由末尾斜杠等价：/api/companies/ 正常返回", async () => {
  const app = makeApp({ adapters: [] });
  const { response } = await call(app, "/api/companies/");
  assert.equal(response.status, 200);
});

test("CORS：WEB_ORIGIN 单来源回显；多来源按请求 Origin 命中回显并加 Vary", async () => {
  const single = makeApp({ adapters: [], env: { WEB_ORIGIN: "https://hsbus.example" } });
  const singleRes = await call(single, "/api/health");
  assert.equal(singleRes.response.headers.get("access-control-allow-origin"), "https://hsbus.example");

  const multi = makeApp({
    adapters: [],
    env: { WEB_ORIGIN: "https://a.example, https://b.example" },
  });

  const matched = await call(multi, "/api/health", { headers: { origin: "https://b.example" } });
  assert.equal(matched.response.headers.get("access-control-allow-origin"), "https://b.example");
  assert.equal(matched.response.headers.get("vary"), "Origin");

  const unmatched = await call(multi, "/api/health", { headers: { origin: "https://c.example" } });
  assert.equal(unmatched.response.headers.get("access-control-allow-origin"), "https://a.example");
});

test("env.API_VERSION 生效；deps.version 优先", async () => {
  const fromEnv = makeApp({ adapters: [], env: { API_VERSION: "1.2.3" } });
  const envData = okData((await call<HealthDataWithProbe>(fromEnv, "/api/health")).body);
  assert.equal(envData.version, "1.2.3");

  const fromDeps = makeApp({ adapters: [], env: { API_VERSION: "1.2.3" }, version: "9.9.9" });
  const depsData = okData((await call<HealthDataWithProbe>(fromDeps, "/api/health")).body);
  assert.equal(depsData.version, "9.9.9");
});

test("注入 now：meta.fetchedAt 为固定 ISO，durationMs 为 0", async () => {
  const app = makeApp({ adapters: [] });
  const { body } = await call<HealthData>(app, "/api/health");
  assert.equal(body.meta.fetchedAt, FIXED_ISO);
  assert.equal(body.meta.durationMs, 0);
  assertMetaShape(body.meta);
});

test("请求级超时：适配器挂起也能在 timeoutMs 后回 504 TIMEOUT", async () => {
  const hanging = createFakeAdapter({
    company: "01",
    listLines: () => new Promise<never>(() => undefined),
  });
  const app = makeApp({ adapters: [hanging], timeoutMs: 25 });
  const startedAt = Date.now();
  const { response, body } = await call(app, "/api/lines?company=01");
  const elapsed = Date.now() - startedAt;

  assert.equal(response.status, 504);
  assert.equal(errorOf(body).code, "TIMEOUT");
  assert.ok(elapsed >= 20, `应等待超时预算，实际 ${elapsed}ms`);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("未知异常兜底 500 INTERNAL，且不泄露内部错误信息", async () => {
  const breaker = createFakeAdapter({
    company: "01",
    listLines: async () => {
      throw new Error("boom-internal-detail");
    },
  });
  const app = makeApp({ adapters: [breaker] });
  const { response, body } = await call(app, "/api/lines?company=01");
  assert.equal(response.status, 500);
  const error = errorOf(body);
  assert.equal(error.code, "INTERNAL");
  assert.equal(error.message, "服务内部错误");
  assert.equal(JSON.stringify(body).includes("boom-internal-detail"), false);
});

test("日志：上游失败写 event=upstream_error，URL 脱敏、无 token/body", async () => {
  const lines: string[] = [];
  const failing = createFakeAdapter({
    company: "01",
    listLines: async () => {
      throw upstreamError("01", "http", 503);
    },
  });
  const app = makeApp({ adapters: [failing], logger: (line) => lines.push(line) });
  await call(app, "/api/lines?company=01");

  assert.equal(lines.length, 1, `应恰好记录一条日志，实际：${JSON.stringify(lines)}`);
  const logged = lines[0]!;
  assert.equal(logged.includes("upstream_error"), true);
  assert.equal(logged.includes("\"company\":\"01\""), true);
  assert.equal(logged.includes("\"kind\":\"http\""), true);
  // token 被 redactUrl 换成 ***，原始 token 与上游 body 都不进日志
  assert.equal(logged.includes("secret-token"), false);
  assert.equal(logged.includes("token=%2A%2A%2A") || logged.includes("token=***"), true);
  assert.equal(logged.includes("SECRET_BODY_SHOULD_NOT_LEAK"), false);
});
