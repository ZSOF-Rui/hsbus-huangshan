/**
 * 01 黄山市公交（uni-app + api-gateway）适配器单测。
 *
 * 全部用 fixtures/01 的真实抓包，假 fetch 只替换网络层：
 * - GetAllLine 598KB → 46 条线路 × 双方向 = 92 条 summary
 * - GetLineInfo 128KB → 上行 23 站 + 329 轨迹点 / 下行 22 站 + 335 轨迹点
 * - GetLineVehicle 深夜空数组、GetVehicleByStationId 嵌套、Fuzzy 2808 站点
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createUniApp01Adapter } from "../../src/providers/uni-app01.ts";
import { UpstreamError } from "../../src/errors.ts";
import { wgs84ToGcj02 } from "../../src/coord.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import {
  createFixtureFetch,
  createTestContext,
  jsonBody,
  readFixture,
} from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_URL = "https://p8989.huangshangongjiaobj.com/api-gateway/";
const LINE_ID = "7cf938a5bb074d63b6fd9e53ff6fdd92";
const STATION_ID = "c787e9dc02c448679e5416533b2bc139";

const LOGIN_ROUTE: FixtureRoute = {
  name: "login",
  match: /home\/api\/home\/login_rs_wx/,
  reply: { file: "fixtures/01/00_login.json" },
};

/** 标准 01 全量路由（登录 + 5 个数据接口） */
function standardRoutes(): FixtureRoute[] {
  return [
    LOGIN_ROUTE,
    {
      name: "all-line",
      match: /BaseData\/GetAllLine/,
      reply: { file: "fixtures/01/10_allline.json" },
    },
    {
      name: "line-info",
      match: /BaseData\/GetLineInfo/,
      reply: { file: "fixtures/01/30_lineinfo.json" },
    },
    {
      name: "line-vehicle",
      match: /RealData\/GetLineVehicle/,
      reply: (url) => ({
        file: url.includes("direction=1") ? "fixtures/01/22_linevehicle_d1.json" : "fixtures/01/21_linevehicle_d0.json",
      }),
    },
    {
      name: "station-vehicle",
      match: /BusApp\/GetVehicleByStationId/,
      reply: { file: "fixtures/01/50_station_vehicles.json" },
    },
    {
      name: "station-fuzzy",
      match: /BusApp\/GetVehicleByStationFuzzy/,
      reply: { file: "fixtures/01/53_fuzzy.json" },
    },
  ];
}

function createAdapter(fixtureFetch = createFixtureFetch(standardRoutes())) {
  const config: AdapterConfig = { company: "01", baseUrl: BASE_URL, fetchImpl: fixtureFetch.fetch };
  return { adapter: createUniApp01Adapter(config), fixtureFetch };
}

test("01 listLines：过滤老系统/徽州区/屯休/屯歙后 32 条线路 × 双向 = 64 条 summary，M/S 时间映射正确", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  // 原始 46 条线路里有 14 条命中隐藏关键词（老系统 8 + 徽州区 2 + 屯休公交 2 + 屯歙公交 2）
  assert.equal(lines.length, 64);
  assert.equal(new Set(lines.map((line) => line.nativeId)).size, 32);
  assert.deepEqual([...new Set(lines.map((line) => line.direction))].sort(), [0, 1]);
  assert.ok(lines.every((line) => line.company === "01" && line.id.startsWith("01:") && line.realtime));
  for (const keyword of ["老系统", "徽州区", "屯休公交", "屯歙公交"]) {
    assert.ok(
      lines.every((line) => !line.name.includes(keyword)),
      `不应展示含「${keyword}」的线路`,
    );
  }

  // 源站的「机  动  线」是排版空格：不折叠的话前端按「机动」搜不到这条线
  assert.ok(lines.some((line) => line.name === "机动线"), "汉字之间的空格应被折叠");
  assert.ok(lines.every((line) => !/[一-鿿] [一-鿿]/.test(line.name)), "线路名不应残留中文之间的空格");

  const up = lines.find((line) => line.id === `01:${LINE_ID}:0`);
  assert.ok(up, "应有 1 路上行 summary");
  assert.equal(up.name, "1路");
  assert.equal(up.startStation, "火车站站前广场");
  assert.equal(up.endStation, "花鸟市场");
  // 01 前端 chunk 证据：上行用 MFirstTime/MLastTime
  assert.equal(up.firstTime, "07:10");
  assert.equal(up.lastTime, "18:30");

  const down = lines.find((line) => line.id === `01:${LINE_ID}:1`);
  assert.ok(down);
  assert.equal(down.startStation, "花鸟市场");
  assert.equal(down.endStation, "火车站站前广场");
  assert.equal(down.firstTime, "06:40");
  assert.equal(down.lastTime, "18:00");

  // 登录只发生一次（token 走 600s 缓存）
  assert.equal(fixtureFetch.count(/login_rs_wx/), 1);
});

test("01 getLine：按 direction 自选 Up/Down 站表，isStation=0 的点进 polyline", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);

  const up = await adapter.getLine(LINE_ID, 0, ctx);
  assert.equal(up.stations.length, 23);
  assert.equal(up.polyline.length, 329);
  assert.equal(up.stations[0]?.nativeId, STATION_ID);
  assert.equal(up.stations[0]?.name, "火车站站前广场");
  assert.equal(up.stations[0]?.seq, 1);
  assert.ok((up.stations[0]?.point.lng ?? 0) > 118 && (up.stations[0]?.point.lat ?? 0) > 29, "坐标应在黄山");
  assert.equal(up.startStation, "火车站站前广场");
  assert.equal(up.endStation, "花鸟市场");
  assert.match(up.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);

  const down = await adapter.getLine(LINE_ID, 1, ctx);
  assert.equal(down.stations.length, 22);
  assert.equal(down.polyline.length, 335);
  assert.equal(down.stations[0]?.name, "花鸟市场");
});

test("01 getVehicles：深夜空数组 + Authorization 头是 token <值>", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);

  const vehicles = await adapter.getVehicles(LINE_ID, 0, ctx);
  assert.deepEqual(vehicles, []);

  const vehicleCall = fixtureFetch.calls.find((call) => call.url.includes("GetLineVehicle"));
  assert.ok(vehicleCall, "应请求 GetLineVehicle");
  assert.match(vehicleCall.url, /GetLineVehicle\?lineId=7cf938a5bb074d63b6fd9e53ff6fdd92&direction=0/);
  assert.equal(vehicleCall.init?.headers?.Authorization, "token 00000000000000000000000000000001");
});

test("01 getStationArrivals：站点→线路→RealVehicleList（深夜 RealVehicleList 为空）", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const result = await adapter.getStationArrivals?.(STATION_ID, ctx);

  assert.ok(result);
  assert.deepEqual(result.vehicles, []);
  assert.deepEqual(result.arrivals, []);
  const call = fixtureFetch.calls.find((item) => item.url.includes("GetVehicleByStationId"));
  assert.ok(call);
  assert.match(call.url, new RegExp(`stationId=${STATION_ID}`));
});

test("01 searchStations：本地过滤 Fuzzy 全量 2808 站点（源站没过滤）+ 按站名去重", async () => {
  const { adapter, fixtureFetch } = createAdapter();
  const ctx = createTestContext(fixtureFetch);
  const stations = await adapter.searchStations?.("火车站", ctx);

  assert.ok(stations);
  assert.equal(stations.length, 2, "应只剩「火车站」「火车站站前广场」两个不同站名");
  assert.deepEqual(stations.map((station) => station.name).sort(), ["火车站", "火车站站前广场"]);
  for (const station of stations) {
    assert.ok(station.name.includes("火车站"));
    assert.equal(station.nativeId.length > 0, true);
    assert.ok(station.point.lng > 118 && station.point.lng < 119, "坐标应在黄山范围");
  }
});

test("01 错误路径：GetAllLine HTTP 500 → UpstreamError(kind=http,status=500)", async () => {
  const fixtureFetch = createFixtureFetch([
    LOGIN_ROUTE,
    {
      name: "all-line-500",
      match: /BaseData\/GetAllLine/,
      reply: { status: 500, body: jsonBody({ code: 500, message: "boom" }) },
    },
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

test("01 鉴权重试：首次数据请求 HTTP 401 → 清 token 重登一次后成功", async () => {
  let allLineCalls = 0;
  const fixtureFetch = createFixtureFetch([
    {
      name: "login",
      match: /home\/api\/home\/login_rs_wx/,
      reply: { file: "fixtures/01/00_login.json" },
    },
    {
      name: "all-line-401-first",
      match: /BaseData\/GetAllLine/,
      reply: () => {
        allLineCalls += 1;
        return allLineCalls === 1
          ? { status: 401, body: jsonBody({ code: 401, message: "token expired" }) }
          : { file: "fixtures/01/10_allline.json" };
      },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);

  const lines = await adapter.listLines(ctx);
  assert.equal(lines.length, 64);
  assert.equal(fixtureFetch.count(/login_rs_wx/), 2, "401 后应重新登录一次");
  assert.equal(allLineCalls, 2);
  assert.equal(readFixture("fixtures/01/00_login.json").includes("00000000000000000000000000000001"), true);
});

test("01 白天有车：plate=VehicleLicence（皖J），id=VehicleNo，当前站/设备进 extra", async () => {
  // 2026-10-21 白天真实响应：VehicleLicence 才是车牌，VehicleNo 是车辆编号
  const fixtureFetch = createFixtureFetch([
    LOGIN_ROUTE,
    {
      name: "line-vehicle-daytime",
      match: /RealData\/GetLineVehicle/,
      reply: { file: "fixtures/01/60_linevehicle_daytime_d0.json" },
    },
  ]);
  const { adapter } = createAdapter(fixtureFetch);
  const ctx = createTestContext(fixtureFetch);
  const vehicles = await adapter.getVehicles(LINE_ID, 0, ctx);

  assert.equal(vehicles.length, 1);
  const vehicle = vehicles[0];
  assert.ok(vehicle);
  assert.equal(vehicle.id, "90001");
  assert.equal(vehicle.plate, "皖J90001");
  assert.match(vehicle.plate ?? "", /^皖J/);
  assert.equal(vehicle.direction, 0);
  assert.equal(vehicle.lineId, `01:${LINE_ID}:0`);
  // 01 源站坐标实为 WGS-84：对外转换为 GCJ-02，原始点保留在 extra.rawPoint
  const rawPoint = { lng: 118.32775333333333, lat: 29.720771666666668 };
  assert.deepEqual(vehicle.extra?.rawPoint, rawPoint);
  assert.deepEqual(vehicle.point, wgs84ToGcj02(rawPoint));
  assert.equal(vehicle.extra?.currentStationId, "4265e426a99f48e3a0279ce32d528278");
  assert.equal(vehicle.extra?.currentStationName, "屯溪五中");
  assert.equal(vehicle.extra?.previousStationId, "2937e93b41984d81b7669edfe89eb8e9");
  assert.equal(vehicle.extra?.previousStationName, "市中心血站");
  assert.equal(vehicle.extra?.deviceId, "90001_hsgj_demo");
  assert.equal(vehicle.extra?.licence, "皖J90001");
});
