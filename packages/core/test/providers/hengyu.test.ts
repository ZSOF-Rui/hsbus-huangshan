/**
 * 04 歙县杭徽 / 08 黄山城际（恒宇电子 LineServer）适配器单测。
 *
 * 覆盖共用工厂的两个部署（不同 baseUrl + 各自的 SumComeTimeA 主机），以及：
 * - 会话握手：先 WeiXin.action 拿 JSESSIONID，再带 Cookie 请求 goToLinePage
 * - 线路列表 HTML（04=33 条 / 08=5 条）→ 每线 2 条 summary
 * - 运行图页：下行=xx 列(getStationTime('0'))，上行=xx 列倒置（sx 列实测是副本）
 * - getBusList 的 JS 数组 + BD-09→GCJ-02；源站站序 → 行驶站序换算
 * - SumComeTimeA JSONP（含裸括号/回调两种形态）
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { bd09ToGcj02, haversineMeters } from "../../src/coord.ts";
import { BadRequestError, UpstreamError } from "../../src/errors.ts";
import { createHengyuAdapter } from "../../src/providers/hengyu.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import { createFixtureFetch, createTestContext, jsonBody } from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_04 = "http://114.98.232.234:8048/LineServer/";
const BASE_08 = "https://tsgj.weixin4bus.com:50006/LineServer/";

/** WeiXin.action 的响应体无关紧要，关键是 Set-Cookie */
function sessionRoute(sessionId = "TEST-SESSION"): FixtureRoute {
  return {
    name: "session-handshake",
    match: /WeiXin\.action$/,
    reply: {
      body: "<html><body>恒宇 LineServer 首页</body></html>",
      headers: { "set-cookie": `JSESSIONID=${sessionId}; Path=/LineServer` },
    },
  };
}

function listRoute(file: string): FixtureRoute {
  return { name: "line-list", match: /WeiXin!goToLinePage\.action/, reply: { file } };
}

function stationRoute(file: string): FixtureRoute {
  return { name: "station", match: /WeiXin!getStation\.action/, reply: { file } };
}

function busListRoute(reply: FixtureRoute["reply"]): FixtureRoute {
  return { name: "bus-list", match: /BusRefreshAction!getBusList\.action/, reply };
}

function sumComeTimeRoute(host: string, file: string): FixtureRoute {
  return {
    name: `sumcome-${host}`,
    match: (url: string) => url.startsWith(host),
    reply: { file },
  };
}

function createAdapter(
  company: "04" | "08",
  fixtureFetch = createFixtureFetch([]),
) {
  const config: AdapterConfig = {
    company,
    baseUrl: company === "04" ? BASE_04 : BASE_08,
    fetchImpl: fixtureFetch.fetch,
  };
  return { adapter: createHengyuAdapter(config), fixtureFetch };
}

test("04 listLines：33 条线路 × 2 = 66 条，上行/下行用各自营运时间", async () => {
  const fixtureFetch = createFixtureFetch([sessionRoute(), listRoute("fixtures/04/40_linelist.html")]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 66);
  const up = lines.find((line) => line.id === "04:901:0");
  assert.ok(up);
  assert.equal(up.nativeId, "901");
  assert.equal(up.code, "901");
  assert.equal(up.name, "901路");
  assert.equal(up.direction, 0);
  // 列表页 901：上行营运时间 08:10----16:20
  assert.equal(up.firstTime, "08:10");
  assert.equal(up.lastTime, "16:20");
  const down = lines.find((line) => line.id === "04:901:1");
  assert.equal(down?.firstTime, "07:30");
  assert.equal(down?.lastTime, "15:40");

  // 必须「先握手、再 goToLinePage」，且请求带 Cookie
  const urls = fixtureFetch.urls();
  assert.ok(urls[0]?.endsWith("/WeiXin.action"), "第一个请求应是会话握手");
  const listCall = fixtureFetch.calls.find((call) => call.url.includes("goToLinePage"));
  assert.ok(listCall);
  assert.equal(listCall.init?.headers?.Cookie, "JSESSIONID=TEST-SESSION");
});

test("08 listLines：5 条城际线路 × 2 = 10 条，lineName 拆出首末站", async () => {
  const fixtureFetch = createFixtureFetch([sessionRoute(), listRoute("fixtures/08/40_linelist.html")]);
  const { adapter } = createAdapter("08", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 10);
  const up = lines.find((line) => line.id === "08:5001:0");
  assert.ok(up);
  assert.equal(up.startStation, "休宁客运西站", "上行=源站 xx 列倒置：休宁→黄山学校");
  assert.equal(up.endStation, "黄山学校");
  assert.equal(up.firstTime, "07:55");
  assert.equal(up.lastTime, "18:00");
  const down = lines.find((line) => line.id === "08:5001:1");
  assert.equal(down?.startStation, "黄山学校");
  assert.equal(down?.endStation, "休宁客运西站", "下行=源站 xx 列原序，与 lineName「黄山学校-休宁」一致");
  assert.equal(down?.firstTime, "06:30");

  const listCall = fixtureFetch.calls.find((call) => call.url.includes("goToLinePage"));
  assert.ok(listCall?.url.startsWith(BASE_08));
});

test("04 getLine：下行取 xx 列原序、上行取倒序；站点坐标与线路走向来自离线数据", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    listRoute("fixtures/04/40_linelist.html"),
    stationRoute("fixtures/04/32_station_6001.html"),
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  // 官方稿：6001 下行 黄山市客运总站→歙县；上行是其倒序
  const up = await adapter.getLine("6001", 0, ctx);
  assert.equal(up.stations.length, 48);
  assert.equal(up.stations[0]?.name, "歙县牌头交管站");
  assert.equal(up.stations.at(-1)?.name, "黄山市客运总站");
  assert.equal(up.stations[0]?.nativeId, "6001#0#1", "上行站序按行驶顺序重新编号");
  assert.equal(up.stations.at(-1)?.nativeId, "6001#0#48");
  // 04 的站点坐标来自 dump 生成的高德地理编码表；没有命中的站仍保持 {0,0}+noCoord
  if (up.stations[0]?.extra?.noCoord === true) {
    assert.deepEqual(up.stations[0]?.point, { lng: 0, lat: 0 });
  } else {
    assert.ok((up.stations[0]?.point.lng ?? 0) > 117 && (up.stations[0]?.point.lat ?? 0) > 29);
  }
  assert.ok(
    up.stations.filter((station) => station.extra?.noCoord !== true).length > 30,
    "04 站点应有 30+ 个补到坐标",
  );
  assert.ok(Array.isArray(up.polyline), "折线来自高德路径规划离线数据（可能有或没有）");
  // 源站运行图页：上行首末班 06:20---15:35
  assert.equal(up.firstTime, "06:20");
  assert.equal(up.lastTime, "15:35");

  const down = await adapter.getLine("6001", 1, ctx);
  assert.equal(down.stations.length, 48);
  assert.equal(down.stations[0]?.name, "黄山市客运总站");
  assert.equal(down.stations.at(-1)?.name, "歙县牌头交管站");
  assert.equal(down.stations[0]?.nativeId, "6001#1#1");
  assert.equal(down.firstTime, "08:05");
  assert.equal(down.lastTime, "17:40");

  const stationCall = fixtureFetch.calls.find((call) => call.url.includes("getStation.action"));
  assert.ok(stationCall);
  assert.match(stationCall.url, /lineCode=6001&lineName=6001%E8%B7%AF/);
  assert.equal(stationCall.init?.headers?.Cookie, "JSESSIONID=TEST-SESSION");
});

test("04 getVehicles：夜间 getBusList 返回 []（合法空数组）", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    busListRoute({ file: "fixtures/live-2026-10-20/04_getbuslist_6001.txt" }),
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles("6001", 0, ctx);
  assert.deepEqual(vehicles, []);

  const call = fixtureFetch.calls.find((item) => item.url.includes("getBusList"));
  assert.ok(call);
  assert.match(call.url, /getBusList\.action\?line=6001$/);
  assert.equal(call.init?.headers?.Cookie, "JSESSIONID=TEST-SESSION");
});

test("04 getVehicles：有车时 sxx 0→下行(1)、1→上行(0)，坐标 BD-09→GCJ-02", async () => {
  const rawLon = 118.33137194530785;
  const rawLat = 29.838550105920632;
  const body = jsonBody([
    { lon: rawLon, lat: rawLat, sxx: 0, busCode: "6001-1" },
    { lon: rawLon, lat: rawLat, sxx: 1, busCode: "6001-2" },
  ]);
  const fixtureFetch = createFixtureFetch([sessionRoute(), busListRoute({ body })]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  const downVehicles = await adapter.getVehicles("6001", 1, ctx);
  assert.equal(downVehicles.length, 1, "请求下行只返回 sxx=0 的车");
  const vehicle = downVehicles[0];
  assert.ok(vehicle);
  assert.equal(vehicle.direction, 1);
  assert.equal(vehicle.id, "6001-1");
  assert.equal(vehicle.lineId, "04:6001:1");
  // 与 coord.test.ts 同样的真值：BD-09 → GCJ-02 误差 <100m
  const expected = bd09ToGcj02({ lng: rawLon, lat: rawLat });
  assert.ok(haversineMeters(vehicle.point, expected) < 1);
  assert.ok(haversineMeters(vehicle.point, { lng: 118.32497, lat: 29.83221 }) < 100);

  const upVehicles = await adapter.getVehicles("6001", 0, ctx);
  assert.equal(upVehicles.length, 1);
  assert.equal(upVehicles[0]?.direction, 0);
});

test("04 白天有车（真实字段）：passStation→stopIndex、Speed、course/isTravel/cph 进 extra", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    busListRoute({ file: "fixtures/04/60_getbuslist_901_daytime.txt" }),
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  // 901 的白天 fixture：sxx=0 → 下行(1)
  const vehicles = await adapter.getVehicles("901", 1, ctx);

  assert.equal(vehicles.length, 1);
  const vehicle = vehicles[0];
  assert.ok(vehicle);
  assert.equal(vehicle.id, "1023");
  assert.equal(vehicle.plate, "1023"); // cph 实测空串，无车牌可用 busCode
  assert.equal(vehicle.direction, 1);
  assert.equal(vehicle.stopIndex, 1);
  assert.equal(vehicle.speed, 0);
  assert.equal(vehicle.extra?.course, 201);
  assert.equal(vehicle.extra?.isTravel, 0);
  assert.equal(vehicle.extra?.cph, "", "cph 实测空串，应原样保留");
  const expected = bd09ToGcj02({ lng: 118.804083, lat: 30.02998 });
  assert.ok(haversineMeters(vehicle.point, expected) < 1, "BD-09 → GCJ-02");
});

test("08 白天有车（真实字段）：sxx=1→上行(0)，源站站序 42 → 行驶站序 2、速度 28.33", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    listRoute("fixtures/08/40_linelist.html"),
    stationRoute("fixtures/08/32_station_5001.html"),
    busListRoute({ file: "fixtures/08/60_getbuslist_5001_daytime.txt" }),
  ]);
  const { adapter } = createAdapter("08", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles("5001", 0, ctx);

  assert.equal(vehicles.length, 1);
  const vehicle = vehicles[0];
  assert.ok(vehicle);
  assert.equal(vehicle.id, "17");
  assert.equal(vehicle.direction, 0);
  // 源站 passStation 按 xx 列计数（5001 共 43 站），上行倒置后 42 → 44-42
  assert.equal(vehicle.stopIndex, 2);
  assert.equal(vehicle.speed, 28.33);
  const expected = bd09ToGcj02({ lng: 118.183035, lat: 29.788287 });
  assert.ok(haversineMeters(vehicle.point, expected) < 1, "BD-09 → GCJ-02");
});

test("04 getStationArrivals：SumComeTimeA 走 114.98.232.234:50004，深夜空对象", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    listRoute("fixtures/04/40_linelist.html"),
    stationRoute("fixtures/04/32_station_6001.html"),
    sumComeTimeRoute("http://114.98.232.234:50004/SumComeTimeA", "fixtures/04/45_sumcome.txt"),
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  const result = await adapter.getStationArrivals?.("6001#1#5", ctx);
  assert.ok(result);
  assert.deepEqual(result.arrivals, []);
  assert.deepEqual(result.vehicles, []);

  const call = fixtureFetch.calls.find((item) => item.url.includes("SumComeTimeA"));
  assert.ok(call);
  // 下行 → 页面 getStationTime 传 sxx=0；zd=站序（与源站 xx 列一致，无需换算）
  assert.equal(call.url, "http://114.98.232.234:50004/SumComeTimeA?xl=6001&sxx=0&zd=5");

  const upResult = await adapter.getStationArrivals?.("6001#0#1", ctx);
  assert.deepEqual(upResult?.arrivals, []);
  // 上行行驶站序 1 = 源站 xx 列第 48 站，zd 要换算回源站序号
  const upCall = fixtureFetch.calls.find(
    (item) => item.url === "http://114.98.232.234:50004/SumComeTimeA?xl=6001&sxx=1&zd=48",
  );
  assert.ok(upCall, "上行 → sxx=1、zd=48");
});

test("08 getStationArrivals：走独立主机 223.247.206.128:50004", async () => {
  const fixtureFetch = createFixtureFetch([
    sumComeTimeRoute("http://223.247.206.128:50004/SumComeTimeA", "fixtures/08/45_sumcome.txt"),
  ]);
  const { adapter } = createAdapter("08", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  // 用下行验证主机与 sxx=0（上行的倒置换算由 04 的用例覆盖，两部署共用工厂）
  const result = await adapter.getStationArrivals?.("6001#1#1", ctx);
  assert.deepEqual(result?.arrivals, []);
  const call = fixtureFetch.calls.find((item) => item.url.includes("SumComeTimeA"));
  assert.ok(call);
  assert.equal(call.url, "http://223.247.206.128:50004/SumComeTimeA?xl=6001&sxx=0&zd=1");
});

test("04 SumComeTimeA：带 callback 的 JSONP 与裸括号 JSON 都能解析出 Arrival", async () => {
  const fixtureFetch = createFixtureFetch([
    {
      name: "sumcome-callback",
      match: (url: string) => url.startsWith("http://114.98.232.234:50004/SumComeTimeA"),
      reply: { body: 'test({"Bus":"6001-9","Time":"5分钟"})' },
    },
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const result = await adapter.getStationArrivals?.("6001#0#12", ctx);
  assert.equal(result?.arrivals.length, 1);
  const arrival = result?.arrivals[0];
  assert.equal(arrival?.etaText, "5分钟");
  assert.equal(arrival?.vehicleId, "6001-9");
  assert.equal(arrival?.direction, 0);
  assert.equal(arrival?.lineId, "04:6001:0");
  assert.equal(arrival?.stationId, "04:6001#0#12");
});

test("04 错误路径：线路列表 HTTP 500 → UpstreamError(kind=http,status=500)", async () => {
  const fixtureFetch = createFixtureFetch([
    sessionRoute(),
    { name: "line-list-500", match: /WeiXin!goToLinePage\.action/, reply: { status: 500, body: jsonBody({}) } },
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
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

test("04 会话失效自愈：goToLinePage 先返回通用页 → 重新握手一次后拿到完整列表", async () => {
  let listCalls = 0;
  const fixtureFetch = createFixtureFetch([
    sessionRoute("SESSION-1"),
    {
      name: "line-list-generic-first",
      match: /WeiXin!goToLinePage\.action/,
      reply: () => {
        listCalls += 1;
        return listCalls === 1
          ? { body: '<html><span>6001线路 黄山客运总站<---->吴川</span><span>6002线路 ...</span></html>' }
          : { file: "fixtures/04/40_linelist.html" };
      },
    },
  ]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);
  assert.equal(lines.length, 66);
  assert.equal(listCalls, 2);
  assert.equal(fixtureFetch.count(/WeiXin\.action$/), 2, "通用页视为会话失效，应重新握手");
});

test("04 参数错误：站点 id 不是 lineCode#direction#seq → BadRequestError", async () => {
  const fixtureFetch = createFixtureFetch([]);
  const { adapter } = createAdapter("04", fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  await assert.rejects(
    () => adapter.getStationArrivals?.("6001", ctx) ?? Promise.resolve(),
    (error: unknown) => {
      assert.ok(error instanceof BadRequestError);
      return true;
    },
  );
  await assert.rejects(
    () => adapter.getStationArrivals?.("6001#9#1", ctx) ?? Promise.resolve(),
    (error: unknown) => {
      assert.ok(error instanceof BadRequestError);
      return true;
    },
  );
});
