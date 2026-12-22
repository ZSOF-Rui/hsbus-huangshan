/**
 * 02 徽安行（大道掌上公交）适配器单测。
 *
 * 关键源站规则（实测）：
 * - 免登录 getToken，后续请求头 `token: <uuid>`
 * - areaCode 线路表的 info[].direction 是 1/2（1→上行 0，2→下行 1）
 * - details 必须带 direction=1/2，缺了直接 HTTP 400（fixture 02/11）
 * - lineCars 用 lineCode（8001）不是 lineId（137），用错直接 HTTP 400（fixture 02/12）
 * - 站点同时给 GCJ-02 与 BD-09，取 longitude/latitude
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bd09ToGcj02, haversineMeters, isValidPoint } from "../../src/coord.ts";
import { UpstreamError } from "../../src/errors.ts";
import { createDadao02Adapter } from "../../src/providers/dadao02.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import {
  createFixtureFetch,
  createTestContext,
  jsonBody,
  readFixture,
} from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_URL = "http://app.ahxdbus.cn/api";

const TOKEN_ROUTE: FixtureRoute = {
  name: "token",
  match: /bus\/index\/getToken/,
  reply: { file: "fixtures/02/00_token.json" },
};

function standardRoutes(): FixtureRoute[] {
  return [
    TOKEN_ROUTE,
    {
      name: "area-lines",
      match: /line\/get\/areaCode/,
      reply: { file: "fixtures/02/02_lines_341004.json" },
    },
    {
      name: "details",
      match: /line\/get\/details/,
      reply: { file: "fixtures/02/10_details_137_1.json" },
    },
    {
      name: "line-cars",
      match: /line\/get\/lineCars/,
      reply: { file: "fixtures/02/13_linecars_code.json" },
    },
    {
      name: "station-like",
      match: /station\/get\/siteNameLike/,
      reply: { file: "fixtures/02/05_siteNameLike.json" },
    },
  ];
}

function createAdapter(fixtureFetch = createFixtureFetch(standardRoutes())) {
  const config: AdapterConfig = { company: "02", baseUrl: BASE_URL, fetchImpl: fixtureFetch.fetch };
  return { adapter: createDadao02Adapter(config), fixtureFetch };
}

test("02 listLines：23 条线路 × info 双方向 = 46 条，direction 1/2 映射为 0/1", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 46);
  assert.ok(lines.every((line) => line.company === "02" && line.id.startsWith("02:")));

  const up = lines.find((line) => line.id === "02:137:0");
  assert.ok(up);
  assert.equal(up.name, "1路");
  assert.equal(up.code, "8001");
  assert.equal(up.startStation, "城北站");
  assert.equal(up.endStation, "呈坎");
  assert.equal(up.direction, 0);
  assert.equal(up.firstTime, "6:00");

  const down = lines.find((line) => line.id === "02:137:1");
  assert.ok(down);
  assert.equal(down.startStation, "呈坎");
  assert.equal(down.endStation, "城北站");
  // 源站 downLinkStartTime=null → 不编造时间
  assert.equal(down.firstTime, undefined);
});

test("02 getLine：调源站必须用 direction=1，站点取 GCJ-02（不是 bd09）", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const detail = await adapter.getLine("137", 0, ctx);

  assert.equal(detail.stations.length, 21);
  assert.equal(detail.polyline.length, 0, "源站没有折线数据，不许编造");
  assert.equal(detail.stations[0]?.name, "城北站");
  assert.equal(detail.stations[0]?.seq, 1);
  assert.equal(detail.stations.at(-1)?.name, "呈坎");
  assert.equal(detail.startStation, "城北站");
  assert.equal(detail.endStation, "呈坎");

  // 源站方向编码：项目 direction 0 → 源站 1
  const detailsCall = fixtureFetch.calls.find((call) => call.url.includes("line/get/details"));
  assert.ok(detailsCall);
  assert.match(detailsCall.url, /lineId=137&direction=1/);

  // 双坐标真值校验：适配器取 GCJ；用 bd09→gcj02 换算后误差应 < 100m（同 coord.test.ts）
  const raw = JSON.parse(readFixture("fixtures/02/10_details_137_1.json")) as {
    data: { busStations: Array<{ longitude: number; latitude: number; bdlog: number; bdlat: number }> };
  };
  const rawStation = raw.data.busStations[0];
  assert.ok(rawStation);
  const station = detail.stations[0];
  assert.ok(station);
  assert.equal(station.point.lng, rawStation.longitude);
  assert.equal(station.point.lat, rawStation.latitude);
  const converted = bd09ToGcj02({ lng: rawStation.bdlog, lat: rawStation.bdlat });
  assert.ok(haversineMeters(converted, station.point) < 100, "GCJ 与 bd09 换算误差应 <100m");
  assert.ok(station.point.lng > 118 && station.point.lng < 119);
});

test("02 getVehicles：lineCars 用 lineCode=8001（不是 lineId=137），深夜空数组", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles("137", 0, ctx);
  assert.deepEqual(vehicles, []);

  const carsCall = fixtureFetch.calls.find((call) => call.url.includes("line/get/lineCars"));
  assert.ok(carsCall, "应请求 lineCars");
  assert.match(carsCall.url, /lineCode=8001/);
  assert.match(carsCall.url, /direction=1/);
  assert.equal(carsCall.url.includes("lineId=137"), false, "lineCars 不能传 lineId");
  assert.equal(carsCall.init?.headers?.token, "00000000-0000-4000-8000-000000000002");
});

test("02 token 缓存：多次请求只取一次 token（300s）", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  await adapter.listLines(ctx);
  await adapter.getLine("137", 0, ctx);
  await adapter.getVehicles("137", 1, ctx);
  assert.equal(fixtureFetch.count(/bus\/index\/getToken/), 1);
});

test("02 searchStations：siteNameLike 返回站点，坐标在黄山范围", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const stations = await adapter.searchStations?.("汽车", ctx);
  assert.ok(stations);
  assert.deepEqual(stations.map((station) => station.name), ["汽车北站", "瑞兴汽车电子"]);
  for (const station of stations) {
    assert.ok(isValidPoint(station.point));
    assert.ok(station.point.lng > 118 && station.point.lng < 119);
    assert.ok(station.point.lat > 29 && station.point.lat < 30);
  }
});

test("02 错误路径：lineCars HTTP 500 → UpstreamError(kind=http,status=500)", async () => {
  const fixtureFetch = createFixtureFetch([
    TOKEN_ROUTE,
    { name: "area-lines", match: /line\/get\/areaCode/, reply: { file: "fixtures/02/02_lines_341004.json" } },
    { name: "line-cars-500", match: /line\/get\/lineCars/, reply: { status: 500, body: jsonBody({ status: 500 }) } },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  await assert.rejects(
    () => adapter.getVehicles("137", 0, ctx),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.kind, "http");
      assert.equal(error.status, 500);
      return true;
    },
  );
});

test("02 参数错误路径：details 缺 direction 的 400 报文按 HTTP 错误抛出", async () => {
  const fixtureFetch = createFixtureFetch([
    TOKEN_ROUTE,
    {
      name: "details-400",
      match: /line\/get\/details/,
      reply: { status: 400, file: "fixtures/02/11_details_137_no_direction.json" },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  await assert.rejects(
    () => adapter.getLine("137", 0, ctx),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.kind, "http");
      assert.equal(error.status, 400);
      assert.match(String(error.bodySnippet), /direction/);
      return true;
    },
  );
});

test("02 鉴权重试：HTTP 401 → 清 token 重取一次", async () => {
  let areaCalls = 0;
  const fixtureFetch = createFixtureFetch([
    TOKEN_ROUTE,
    {
      name: "area-401-first",
      match: /line\/get\/areaCode/,
      reply: () => {
        areaCalls += 1;
        return areaCalls === 1
          ? { status: 401, body: jsonBody({ status: 401, message: "token expired" }) }
          : { file: "fixtures/02/02_lines_341004.json" };
      },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);
  assert.equal(lines.length, 46);
  assert.equal(fixtureFetch.count(/bus\/index\/getToken/), 2);
  assert.equal(areaCalls, 2);
});
