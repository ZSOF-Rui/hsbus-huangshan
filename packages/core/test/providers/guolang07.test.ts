/**
 * 07 祁门（国朗/畅行触摸屏）适配器单测。
 *
 * fixture（2026-10-21 白天真实抓包）：
 * - 20_GetLineInfoByLine_all.json：88 条 = 44 线路 × Direction 1/2
 * - 30_gps_line1_d1.json：站点 13 个（坐标全 0）+ lineGpsList 字符串（1 辆在途）
 * - 31_gps_line1_d2.json：同线路方向 2，lineGpsList 为 "[]"
 * - 40_GetStationName_kyzx.json：站名联想 ["客运中心","客运中心站"]
 *
 * 坐标系：车辆是 GPS 原始 WGS-84，适配器转 GCJ-02；原始点保留在 extra.rawPoint。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { haversineMeters, isValidPoint, wgs84ToGcj02 } from "../../src/coord.ts";
import { UpstreamError } from "../../src/errors.ts";
import { createGuolang07Adapter } from "../../src/providers/guolang07.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import { createFixtureFetch, createTestContext, jsonBody } from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_URL = "http://wx.qmxgj.com:280/Interact/";
const LINE_ID = "3df40a359e6449e99dd4a52acf114fc0";
/** fixtures/07/30 里那辆在途车的原始 WGS-84 坐标 */
const RAW_POINT = { lng: 117.69011, lat: 29.854252 };

function lineListRoute(): FixtureRoute {
  return {
    name: "line-list",
    match: /TouchScreen\/GetLineInfoByLine/,
    reply: { file: "fixtures/07/20_GetLineInfoByLine_all.json" },
  };
}

function gpsRoute(): FixtureRoute {
  return {
    name: "gps",
    match: /TouchScreen\/GetLineStationGpsData/,
    reply: (url) => ({
      file: url.includes("direction=2")
        ? "fixtures/07/31_gps_line1_d2.json"
        : "fixtures/07/30_gps_line1_d1.json",
    }),
  };
}

function stationNameRoute(): FixtureRoute {
  return {
    name: "station-name",
    match: /TouchScreen\/GetStationName/,
    reply: { file: "fixtures/07/40_GetStationName_kyzx.json" },
  };
}

function standardRoutes(): FixtureRoute[] {
  return [lineListRoute(), gpsRoute(), stationNameRoute()];
}

function createAdapter(fixtureFetch = createFixtureFetch(standardRoutes())) {
  const config: AdapterConfig = { company: "07", baseUrl: BASE_URL, fetchImpl: fixtureFetch.fetch };
  return { adapter: createGuolang07Adapter(config), fixtureFetch };
}

test("07 listLines：88 条 / 44 个 LineId / Direction 1→0、2→1 / 时间 07:10", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 88);
  assert.equal(new Set(lines.map((line) => line.nativeId)).size, 44);
  assert.deepEqual([...new Set(lines.map((line) => line.direction))].sort(), [0, 1]);
  assert.ok(lines.every((line) => line.company === "07" && line.realtime));

  const up = lines.find((line) => line.id === `07:${LINE_ID}:0`);
  assert.ok(up, "1 路上行");
  assert.equal(up.name, "1路");
  assert.equal(up.code, "1");
  assert.equal(up.startStation, "客运中心");
  assert.equal(up.endStation, "中心广场北");
  // `2026/10/21 7:10:00` → `07:10`
  assert.equal(up.firstTime, "07:10");
  assert.equal(up.lastTime, "17:10");
  assert.equal(up.extra?.subFirstTime, "07:30");
  assert.equal(up.extra?.subLastTime, "17:30");

  const down = lines.find((line) => line.id === `07:${LINE_ID}:1`);
  assert.ok(down, "1 路下行");
  assert.equal(down.startStation, "中心广场北");
  assert.equal(down.endStation, "客运中心");

  // 全量线路请求：POST form 参数必须齐全（lineName 空=全部）
  const listCall = fixtureFetch.calls.find((call) => call.url.includes("GetLineInfoByLine"));
  assert.ok(listCall);
  assert.equal(listCall.init?.method, "POST");
  assert.equal(
    listCall.init?.body,
    "lineName=&domainId=false&factoryType=&factoryTypeSort=",
  );
});

test("07 getLine(上行)：13 站、按 SequeNum 排序、坐标/走向来自离线数据、nativeId=LineId#0#序", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const detail = await adapter.getLine(LINE_ID, 0, ctx);

  assert.equal(detail.stations.length, 13);
  assert.equal(detail.direction, 0);
  assert.equal(detail.startStation, "客运中心");
  assert.equal(detail.endStation, "中心广场北");
  assert.equal(detail.firstTime, "07:10");
  assert.equal(detail.lastTime, "17:10");
  assert.ok(Array.isArray(detail.polyline), "折线来自高德路径规划离线数据（可能有或没有）");

  const first = detail.stations[0];
  assert.ok(first);
  assert.equal(first.name, "客运中心");
  assert.equal(first.seq, 1);
  assert.equal(first.nativeId, `${LINE_ID}#0#1`);
  // 有坐标的站来自离线地理编码表；没命中的仍 {0,0}+noCoord，两种都允许
  if (first.extra?.noCoord === true) {
    assert.deepEqual(first.point, { lng: 0, lat: 0 });
    assert.equal(isValidPoint(first.point), false);
  } else {
    assert.equal(isValidPoint(first.point), true);
  }
  assert.equal(detail.stations.at(-1)?.name, "中心广场北");
  assert.equal(detail.stations.at(-1)?.nativeId, `${LINE_ID}#0#13`);

  // 项目 direction 0 → 源站 direction 1
  const gpsCall = fixtureFetch.calls.find((call) => call.url.includes("GetLineStationGpsData"));
  assert.ok(gpsCall);
  assert.match(gpsCall.url, new RegExp(`lineid=${LINE_ID}&direction=1&domainId=false`));
});

test("07 getVehicles(上行)：1 辆、车牌/站序/当前站，WGS-84→GCJ-02 且保留原始点", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles(LINE_ID, 0, ctx);

  assert.equal(vehicles.length, 1);
  const vehicle = vehicles[0];
  assert.ok(vehicle);
  assert.equal(vehicle.id, "9001");
  assert.equal(vehicle.plate, "皖J90021");
  assert.equal(vehicle.direction, 0);
  assert.equal(vehicle.lineId, `07:${LINE_ID}:0`);
  assert.equal(vehicle.lineName, "1");
  assert.equal(vehicle.stopIndex, 5);
  assert.equal(vehicle.extra?.deviceId, "3410009001");
  assert.equal(vehicle.extra?.currentStationId, "6771");
  assert.equal(vehicle.extra?.currentStationName, "综合大市场");
  assert.equal(vehicle.extra?.isOperate, true);
  assert.deepEqual(vehicle.extra?.rawPoint, RAW_POINT);

  // 原始坐标是 WGS-84，输出必须是 GCJ-02（黄山地区偏移量级 ~数百米）
  const expected = wgs84ToGcj02(RAW_POINT);
  assert.ok(haversineMeters(vehicle.point, expected) < 1, "应与 wgs84→gcj02 结果一致");
  const offset = haversineMeters(vehicle.point, RAW_POINT);
  assert.ok(offset > 100 && offset < 1000, `WGS→GCJ 偏移 ${offset.toFixed(0)}m 不符合量级`);
});

test("07 getVehicles(下行)：源站 lineGpsList 为 \"[]\" → 正常返回空数组", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles(LINE_ID, 1, ctx);
  assert.deepEqual(vehicles, []);

  const gpsCall = fixtureFetch.calls.find((call) => call.url.includes("GetLineStationGpsData"));
  assert.ok(gpsCall);
  assert.match(gpsCall.url, new RegExp(`lineid=${LINE_ID}&direction=2&domainId=false`));
});

test("07 searchStations：GetStationName 联想返回 2 个站名（无坐标）", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const stations = await adapter.searchStations?.("客运中心", ctx);

  assert.ok(stations);
  assert.deepEqual(stations.map((station) => station.name), ["客运中心", "客运中心站"]);
  assert.deepEqual(stations.map((station) => station.nativeId), ["客运中心", "客运中心站"]);
  for (const station of stations) {
    assert.equal(station.seq, 0);
    assert.deepEqual(station.point, { lng: 0, lat: 0 });
    assert.equal(station.extra?.noCoord, true);
  }

  const searchCall = fixtureFetch.calls.find((call) => call.url.includes("GetStationName"));
  assert.ok(searchCall);
  assert.equal(searchCall.init?.method, "POST");
  assert.equal(searchCall.init?.body, "stationName=%E5%AE%A2%E8%BF%90%E4%B8%AD%E5%BF%83&domainId=false");
});

test("07 错误路径：线路列表 HTTP 502 → UpstreamError(kind=http,status=502)", async () => {
  const fixtureFetch = createFixtureFetch([
    { name: "line-list-502", match: /GetLineInfoByLine/, reply: { status: 502, body: "bad gateway" } },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  await assert.rejects(
    () => adapter.listLines(ctx),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.kind, "http");
      assert.equal(error.status, 502);
      return true;
    },
  );
});

test("07 解析错误：lineGpsList 不是合法 JSON → UpstreamError(kind=parse)", async () => {
  const fixtureFetch = createFixtureFetch([
    {
      name: "gps-bad-json",
      match: /GetLineStationGpsData/,
      reply: {
        body: jsonBody({ lineGpsList: "[{oops", lineStationInfos: [] }),
      },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  await assert.rejects(
    () => adapter.getVehicles(LINE_ID, 0, ctx),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.kind, "parse");
      return true;
    },
  );
});
