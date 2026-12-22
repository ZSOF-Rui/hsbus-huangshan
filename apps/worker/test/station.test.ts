import test from "node:test";
import assert from "node:assert/strict";
import type { StationQueryData } from "@hsbus/core";
import {
  assertMetaShape,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  makeArrival,
  makeStation,
  makeVehicle,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/station?stationId=：直接到站预测，max-age=10", async () => {
  const fake = createFakeAdapter({
    company: "01",
    arrivals: [makeArrival("01", { lineName: "1路", etaSeconds: 120 })],
    vehicles: [makeVehicle("01", { id: "V1" })],
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(app, "/api/station?company=01&stationId=S1001");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=10, stale-while-revalidate=20");
  const data = okData(body);
  assert.equal(data.company, "01");
  assert.equal(data.station.nativeId, "S1001");
  assert.equal(data.arrivals.length, 1);
  assert.equal(data.vehicles.length, 1);
  assert.equal(typeof data.fetchedAt, "string");
  assert.equal(fake.calls.getStationArrivals, 1);
  assertMetaShape(body.meta);

  const second = await call<StationQueryData>(app, "/api/station?company=01&stationId=S1001");
  assert.equal(fake.calls.getStationArrivals, 1, "同一 stationId 应命中缓存");
  assert.equal(second.body.meta.cached, true);
});

test("GET /api/station?stationName=：先 searchStations 取第一个匹配再查到站", async () => {
  const station = makeStation("01", { nativeId: "S1001", name: "火车站", seq: 1 });
  let searchedFor = "";
  let arrivalsFor = "";
  const fake = createFakeAdapter({
    company: "01",
    stations: [station],
    searchStations: async (query) => {
      searchedFor = query;
      return [station];
    },
    getStationArrivals: async (nativeId) => {
      arrivalsFor = nativeId;
      return { vehicles: [makeVehicle("01")], arrivals: [makeArrival("01")] };
    },
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(
    app,
    `/api/station?company=01&stationName=${encodeURIComponent("火车站")}`,
  );

  assert.equal(response.status, 200);
  assert.equal(searchedFor, "火车站");
  assert.equal(arrivalsFor, "S1001");
  const data = okData(body);
  assert.equal(data.station.name, "火车站");
  assert.deepEqual(data.station.point, { lng: 118.3, lat: 29.7 });
  assert.equal(fake.calls.searchStations, 1);
  assert.equal(fake.calls.getStationArrivals, 1);
});

test("GET /api/station?stationName=：无匹配 → 404 NOT_FOUND", async () => {
  const fake = createFakeAdapter({ company: "01", stations: [] });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(
    app,
    `/api/station?company=01&stationName=${encodeURIComponent("不存在")}`,
  );
  assert.equal(response.status, 404);
  const error = errorOf(body);
  assert.equal(error.code, "NOT_FOUND");
  assert.match(error.message, /不存在/);
});

test("GET /api/station：缺 stationId 和 stationName → 400 BAD_REQUEST", async () => {
  const app = makeApp({ adapters: [createFakeAdapter({ company: "01" })] });
  const { response, body } = await call<StationQueryData>(app, "/api/station?company=01");
  assert.equal(response.status, 400);
  assert.equal(errorOf(body).code, "BAD_REQUEST");
});

test("GET /api/station：02 没有到站能力 → 200 + 空 arrivals（不是错误）", async () => {
  const fake = createFakeAdapter({ company: "02" });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(app, "/api/station?company=02&stationId=S1");
  assert.equal(response.status, 200);
  const data = okData(body);
  assert.deepEqual(data.arrivals, []);
  assert.deepEqual(data.vehicles, []);
  assert.equal(fake.calls.getStationArrivals, 0);
});

test("GET /api/station?stationName=：源站无站点搜索能力 → 501 UNSUPPORTED", async () => {
  const fake = createFakeAdapter({ company: "01", meta: { supports: { stationSearch: false } } });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(
    app,
    `/api/station?company=01&stationName=${encodeURIComponent("火车站")}`,
  );
  assert.equal(response.status, 501);
  const error = errorOf(body);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.message, /stationId|线路详情/);
});

test("GET /api/station：04/08（stationSearch=false）用 stationId 仍可查到站（源站形式 lineCode#direction#seq）", async () => {
  const nativeStationId = "6001#1#5";
  let arrivalsFor = "";
  const fake = createFakeAdapter({
    company: "08",
    getStationArrivals: async (nativeId) => {
      arrivalsFor = nativeId;
      return { vehicles: [makeVehicle("08")], arrivals: [makeArrival("08")] };
    },
  });
  // 显式确认 08 的元数据能力：stationSearch=false
  assert.equal(fake.meta.supports.stationSearch, false);

  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(
    app,
    `/api/station?company=08&stationId=${encodeURIComponent(nativeStationId)}`,
  );
  assert.equal(response.status, 200);
  assert.equal(arrivalsFor, nativeStationId);
  const data = okData(body);
  assert.equal(data.station.nativeId, nativeStationId);
  assert.equal(data.arrivals.length, 1);

  // 同一公司用 stationName 则明确 501（不是 500），并提示走线路详情
  const byName = await call<StationQueryData>(
    app,
    `/api/station?company=08&stationName=${encodeURIComponent("黄山北站")}`,
  );
  assert.equal(byName.response.status, 501);
  const error = errorOf(byName.body);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.message, /不支持站点搜索/);
  assert.match(error.message, /线路详情/);
});

test("GET /api/station?stationName=：适配器缺 searchStations 方法 → 501 UNSUPPORTED", async () => {
  const fake = createFakeAdapter({ company: "01", omit: ["searchStations"] });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(
    app,
    `/api/station?company=01&stationName=${encodeURIComponent("火车站")}`,
  );
  assert.equal(response.status, 501);
  assert.equal(errorOf(body).code, "UNSUPPORTED");
});

test("GET /api/station：上游错误 502 UPSTREAM", async () => {
  const fake = createFakeAdapter({
    company: "01",
    getStationArrivals: async () => {
      throw upstreamError("01", "http", 502);
    },
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<StationQueryData>(app, "/api/station?company=01&stationId=S1");
  assert.equal(response.status, 502);
  const error = errorOf(body);
  assert.equal(error.code, "UPSTREAM");
  assert.equal(error.upstreamStatus, 502);
});

test("GET /api/station：未知公司 404 UNSUPPORTED", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<StationQueryData>(app, "/api/station?company=99&stationId=S1");
  assert.equal(response.status, 404);
  assert.equal(errorOf(body).code, "UNSUPPORTED");
});
