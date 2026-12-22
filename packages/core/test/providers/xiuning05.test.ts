/**
 * 05 休宁（ASP.NET MVC 服务端渲染）适配器单测。
 *
 * 全部是 HTML 解析：
 * - LineList：23 条线路 × 2 方向 = 46 条 summary（卡片两段「首末班(首站)」）
 * - LineResult：站行（cell-1 序 / cell-5 站名 / cell-2+cell-4 到站信息）
 * - StationList：经过某站点的线路 + cell-5 到站文案
 * 源站没有坐标：point={0,0} + extra.noCoord；能力位 vehicles=false → getVehicles 返回 []
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { isValidPoint } from "../../src/coord.ts";
import { UpstreamError } from "../../src/errors.ts";
import { createXiuning05Adapter } from "../../src/providers/xiuning05.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import { createFixtureFetch, createTestContext, jsonBody } from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_URL = "http://wx.xiuningpublictransport.com";

function lineListRoute(): FixtureRoute {
  return { name: "line-list", match: /\/Line\/LineList/, reply: { file: "fixtures/05/linelist.html" } };
}

function lineResultRoute(): FixtureRoute {
  return {
    name: "line-result",
    match: /\/Line\/LineResult/,
    reply: (url) => ({
      file: url.includes("IsUp=False")
        ? "fixtures/live-2026-10-20/05_lineresult_2_down.html"
        : "fixtures/05/lineresult_1.html",
    }),
  };
}

function stationListRoute(): FixtureRoute {
  return { name: "station-list", match: /\/StationPoint\/StationList/, reply: { file: "fixtures/05/stationlist.html" } };
}

function createAdapter(fixtureFetch: ReturnType<typeof createFixtureFetch>) {
  const config: AdapterConfig = { company: "05", baseUrl: BASE_URL, fetchImpl: fixtureFetch.fetch };
  return { adapter: createXiuning05Adapter(config), fixtureFetch };
}

test("05 listLines：23 条线路 × 2 方向 = 46 条，卡片两段时间映射到 up/down", async () => {
  const fixtureFetch = createFixtureFetch([lineListRoute()]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 46);
  assert.ok(lines.every((line) => line.company === "05" && line.realtime === false));

  const up = lines.find((line) => line.id === "05:1:0");
  assert.ok(up);
  assert.equal(up.name, "1路");
  assert.equal(up.direction, 0);
  assert.equal(up.startStation, "齐云山");
  assert.equal(up.endStation, "黄山北站");
  assert.equal(up.firstTime, "07:15");
  assert.equal(up.lastTime, "17:35");

  const down = lines.find((line) => line.id === "05:1:1");
  assert.ok(down);
  assert.equal(down.startStation, "黄山北站");
  assert.equal(down.endStation, "齐云山");
  assert.equal(down.firstTime, "07:10");
  assert.equal(down.lastTime, "17:20");
});

test("05 getLine(上行)：44 站、方向/首末班/首末站来自详情页，坐标按离线地理编码表补全", async () => {
  const fixtureFetch = createFixtureFetch([lineResultRoute()]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const detail = await adapter.getLine("1", 0, ctx);

  assert.equal(detail.stations.length, 44);
  assert.equal(detail.name, "1路");
  assert.equal(detail.startStation, "齐云山");
  assert.equal(detail.endStation, "黄山北站");
  assert.equal(detail.firstTime, "07:15");
  assert.equal(detail.lastTime, "17:35");
  assert.ok(Array.isArray(detail.polyline), "折线来自高德路径规划离线数据（可能有或没有）");

  const first = detail.stations[0];
  assert.ok(first);
  assert.equal(first.seq, 1);
  assert.equal(first.name, "齐云山");
  assert.equal(first.nativeId, "1#0#1");
  // 齐云山 在高德地理编码表里 → 有真实 GCJ-02 坐标，不再是 noCoord
  assert.equal(first.extra?.noCoord, undefined);
  assert.equal(isValidPoint(first.point), true, `齐云山应有坐标，实际 ${JSON.stringify(first.point)}`);
  assert.equal(first.extra?.coordSource, "amap-geocode");

  // 表里没有的站保持 noCoord（不编造坐标）
  const noCoordStations = detail.stations.filter((station) => station.extra?.noCoord === true);
  for (const station of noCoordStations) {
    assert.deepEqual(station.point, { lng: 0, lat: 0 });
    assert.equal(isValidPoint(station.point), false);
  }
  // 至少大部分站有坐标（离线表覆盖 288/341）
  assert.ok(
    detail.stations.filter((station) => isValidPoint(station.point)).length > 30,
    "1 路应有 30+ 个站能补到坐标",
  );
  assert.equal(detail.stations.at(-1)?.name, "黄山北站");

  const call = fixtureFetch.calls.find((item) => item.url.includes("LineResult"));
  assert.ok(call);
  assert.match(call.url, /LineName=1&IsUp=True/);
});

test("05 getLine(下行)：IsUp=False，方向文本/首末班取下行页", async () => {
  const fixtureFetch = createFixtureFetch([lineResultRoute()]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const detail = await adapter.getLine("2", 1, ctx);

  assert.equal(detail.direction, 1);
  assert.equal(detail.stations.length, 23);
  assert.equal(detail.startStation, "新教育学校");
  assert.equal(detail.endStation, "郎斯（海阳庄园）");
  assert.equal(detail.firstTime, "06:40");
  assert.equal(detail.lastTime, "17:45");
  assert.equal(detail.stations[0]?.nativeId, "2#1#1");

  const call = fixtureFetch.calls.find((item) => item.url.includes("LineResult"));
  assert.match(call?.url ?? "", /LineName=2&IsUp=False/);
});

test("05 searchStations：StationList 按站名精确查询返回单站点（坐标来自离线表）", async () => {
  const fixtureFetch = createFixtureFetch([stationListRoute()]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const stations = await adapter.searchStations?.("齐云山", ctx);

  assert.ok(stations);
  assert.equal(stations.length, 1);
  const station = stations[0];
  assert.ok(station);
  assert.equal(station.name, "齐云山");
  assert.equal(station.nativeId, "齐云山");
  // 命中的站补坐标；没命中的保持 noCoord —— 两种都允许，但不能是编造的部分坐标
  if (station.extra?.noCoord === true) {
    assert.deepEqual(station.point, { lng: 0, lat: 0 });
  } else {
    assert.equal(isValidPoint(station.point), true);
  }
});

test("05 getStationArrivals：4 条经过线路（含上下行），深夜 etaText 为空", async () => {
  const fixtureFetch = createFixtureFetch([stationListRoute()]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const result = await adapter.getStationArrivals?.("齐云山", ctx);

  assert.ok(result);
  assert.deepEqual(result.vehicles, []);
  assert.equal(result.arrivals.length, 4);
  assert.deepEqual(
    [...new Set(result.arrivals.map((arrival) => arrival.direction))].sort(),
    [0, 1],
  );
  assert.deepEqual(
    [...new Set(result.arrivals.map((arrival) => arrival.lineId))].sort(),
    ["05:1:0", "05:1:1", "05:黄山旅游专线:0", "05:黄山旅游专线:1"],
  );
  assert.ok(result.arrivals.every((arrival) => arrival.stationName === "齐云山"));
  assert.ok(result.arrivals.every((arrival) => arrival.etaText === undefined));
  assert.ok(result.arrivals.every((arrival) => /^\d{4}-\d{2}-\d{2}T/.test(arrival.capturedAt)));
});

test("05 getVehicles：能力位 vehicles=false → 返回 [] 而不是抛错", async () => {
  const fixtureFetch = createFixtureFetch([]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles("1", 0, ctx);
  assert.deepEqual(vehicles, []);
});

test("05 空站点页：没有「经过【】站点」头 → searchStations 返回 []", async () => {
  const fixtureFetch = createFixtureFetch([
    {
      name: "empty-station",
      match: /\/StationPoint\/StationList/,
      reply: { body: '<html><body><div class="databox-row row-1">无结果</div></body></html>' },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  assert.deepEqual(await adapter.searchStations?.("不存在", ctx), []);
});

test("05 白天到站信息：cell-2「N 辆车」→ vehicleCount，cell-4 车牌 → plate", async () => {
  const fixtureFetch = createFixtureFetch([
    {
      name: "line-result-daytime",
      match: /\/Line\/LineResult/,
      reply: { file: "fixtures/05/60_lineresult_1_daytime.html" },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const detail = await adapter.getLine("1", 0, ctx);

  assert.equal(detail.stations.length, 44);
  // 第 1 站（齐云山）没有到站信息
  assert.equal(detail.stations[0]?.extra?.vehicleCount, undefined);
  // 第 2 站（岩前村）白天 fixture：cell-2「1 辆车」、cell-4「D07688D」
  const second = detail.stations[1];
  assert.ok(second);
  assert.equal(second.name, "岩前村");
  assert.equal(second.extra?.vehicleCount, 1);
  assert.equal(second.extra?.plate, "D07688D");
  assert.match(String(second.extra?.cell2Text), /1 辆车/);
});

test("05 错误路径：LineList HTTP 500 → UpstreamError(kind=http,status=500)", async () => {
  const fixtureFetch = createFixtureFetch([
    { name: "line-list-500", match: /\/Line\/LineList/, reply: { status: 500, body: jsonBody({ error: "boom" }) } },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  await assert.rejects(
    () => adapter.listLines(ctx),
    (error: unknown) => {
      assert.ok(error instanceof UpstreamError);
      assert.equal(error.kind, "http");
      assert.equal(error.status, 500);
      return true;
    },
  );
});
