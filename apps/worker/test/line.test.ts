import test from "node:test";
import assert from "node:assert/strict";
import type { LineDetail } from "@hsbus/core";
import {
  assertMetaShape,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/line：成功返回站点 + 轨迹 + fetchedAt", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<LineDetail>(app, "/api/line?company=01&lineId=1001&direction=0");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
  const data = okData(body);
  assert.equal(data.company, "01");
  assert.equal(data.nativeId, "1001");
  assert.equal(data.direction, 0);
  assert.equal(data.stations.length, 2);
  assert.equal(data.polyline.length, 2);
  assert.equal(typeof data.fetchedAt, "string");
  assert.equal(fake.calls.getLine, 1);
  assertMetaShape(body.meta);
});

test("GET /api/line：缓存 key 含 direction，不同方向各自回源", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });

  await call<LineDetail>(app, "/api/line?company=01&lineId=1001&direction=0");
  await call<LineDetail>(app, "/api/line?company=01&lineId=1001&direction=0");
  assert.equal(fake.calls.getLine, 1);

  await call<LineDetail>(app, "/api/line?company=01&lineId=1001&direction=1");
  assert.equal(fake.calls.getLine, 2);
});

test("GET /api/line：direction 缺省为 0，非法 direction 400", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });

  const missing = await call<LineDetail>(app, "/api/line?company=01&lineId=1001");
  assert.equal(okData(missing.body).direction, 0);

  const invalid = await call<LineDetail>(app, "/api/line?company=01&lineId=1001&direction=2");
  assert.equal(invalid.response.status, 400);
  const error = errorOf(invalid.body);
  assert.equal(error.code, "BAD_REQUEST");
  assert.match(error.message, /direction/);
});

test("GET /api/line：缺 company / 缺 lineId → 400 BAD_REQUEST", async () => {
  const app = makeApp({ adapters: [] });

  const noCompany = await call<LineDetail>(app, "/api/line?lineId=1001");
  assert.equal(noCompany.response.status, 400);
  const noCompanyError = errorOf(noCompany.body);
  assert.equal(noCompanyError.code, "BAD_REQUEST");
  assert.match(noCompanyError.message, /company/);

  const noLineId = await call<LineDetail>(app, "/api/line?company=01");
  assert.equal(noLineId.response.status, 400);
  const noLineIdError = errorOf(noLineId.body);
  assert.equal(noLineIdError.code, "BAD_REQUEST");
  assert.match(noLineIdError.message, /lineId/);
});

test("GET /api/line：未知公司 404 UNSUPPORTED；上游错误 502 UPSTREAM 且不泄露", async () => {
  const app = makeApp({ adapters: [] });
  const unknown = await call<LineDetail>(app, "/api/line?company=99&lineId=1");
  assert.equal(unknown.response.status, 404);
  assert.equal(errorOf(unknown.body).code, "UNSUPPORTED");

  const failing = createFakeAdapter({
    company: "01",
    getLine: async () => {
      throw upstreamError("01", "http", 503);
    },
  });
  const failingApp = makeApp({ adapters: [failing] });
  const { response, body } = await call<LineDetail>(failingApp, "/api/line?company=01&lineId=1001");
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store", "错误响应不应被缓存");
  const error = errorOf(body);
  assert.equal(error.code, "UPSTREAM");
  assert.equal(error.company, "01");
  assert.equal(error.upstreamKind, "http");
  assert.equal(error.upstreamStatus, 503);
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("upstream.invalid"), false);
  assert.equal(serialized.includes("secret-token"), false);
  assert.equal(serialized.includes("SECRET_BODY_SHOULD_NOT_LEAK"), false);
});

test("GET /api/line：上游超时（UpstreamError kind=timeout）→ 504 TIMEOUT", async () => {
  const fake = createFakeAdapter({
    company: "01",
    getLine: async () => {
      throw upstreamError("01", "timeout");
    },
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<LineDetail>(app, "/api/line?company=01&lineId=1001");
  assert.equal(response.status, 504);
  const error = errorOf(body);
  assert.equal(error.code, "TIMEOUT");
  assert.equal(error.company, "01");
});

test("GET /api/line：适配器未注册时给 501 UNSUPPORTED（不是 500）", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<LineDetail>(app, "/api/line?company=01&lineId=1001");
  assert.equal(response.status, 501);
  assert.equal(errorOf(body).code, "UNSUPPORTED");
});
