import test from "node:test";
import assert from "node:assert/strict";
import type { RealtimeData } from "@hsbus/core";
import {
  assertMetaShape,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  makeVehicle,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/realtime：返回该公司该线路的实时车辆，max-age=5", async () => {
  const fake = createFakeAdapter({
    company: "01",
    vehicles: [makeVehicle("01", { id: "V1" }), makeVehicle("01", { id: "V2" })],
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<RealtimeData>(app, "/api/realtime?company=01&lineId=1001&direction=0");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=5, stale-while-revalidate=10");
  const data = okData(body);
  assert.equal(data.company, "01");
  assert.equal(data.lineId, "1001");
  assert.equal(data.direction, 0);
  assert.equal(data.vehicles.length, 2);
  assert.equal(fake.calls.getVehicles, 1);
  assertMetaShape(body.meta);
});

test("GET /api/realtime：TTL 内第二次命中缓存（不回源）", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });

  await call<RealtimeData>(app, "/api/realtime?company=01&lineId=1001&direction=0");
  const second = await call<RealtimeData>(app, "/api/realtime?company=01&lineId=1001&direction=0");
  assert.equal(fake.calls.getVehicles, 1);
  assert.equal(second.body.meta.cached, true);
});

test("GET /api/realtime：direction 缺省 0，并透传给适配器", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });
  const { body } = await call<RealtimeData>(app, "/api/realtime?company=01&lineId=1001");
  const data = okData(body);
  assert.equal(data.direction, 0);
  assert.equal(data.vehicles[0]!.direction, 0);
});

test("GET /api/realtime：05 休宁不支持车辆能力 → 501 UNSUPPORTED", async () => {
  const fake = createFakeAdapter({ company: "05" });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<RealtimeData>(app, "/api/realtime?company=05&lineId=1");
  assert.equal(response.status, 501);
  const error = errorOf(body);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.message, /不提供实时车辆/);
});

test("GET /api/realtime：上游错误 502 UPSTREAM，含 upstreamKind/company", async () => {
  const fake = createFakeAdapter({
    company: "01",
    getVehicles: async () => {
      throw upstreamError("01", "network");
    },
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<RealtimeData>(app, "/api/realtime?company=01&lineId=1001");
  assert.equal(response.status, 502);
  const error = errorOf(body);
  assert.equal(error.code, "UPSTREAM");
  assert.equal(error.upstreamKind, "network");
  assert.equal(error.company, "01");
});

test("GET /api/realtime：缺 lineId → 400；未知公司 → 404", async () => {
  const app = makeApp({ adapters: [createFakeAdapter({ company: "01" })] });
  const noLineId = await call<RealtimeData>(app, "/api/realtime?company=01");
  assert.equal(noLineId.response.status, 400);
  assert.equal(errorOf(noLineId.body).code, "BAD_REQUEST");

  const unknown = await call<RealtimeData>(app, "/api/realtime?company=99&lineId=1");
  assert.equal(unknown.response.status, 404);
  assert.equal(errorOf(unknown.body).code, "UNSUPPORTED");
});
