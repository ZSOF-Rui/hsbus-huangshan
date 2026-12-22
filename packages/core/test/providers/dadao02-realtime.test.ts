/**
 * 02 徽安行 lineCars 实时车辆单测（回归：曾经因为 gpslat/gpslon 字段名「反着写」导致车辆全被丢弃）
 *
 * 真实响应（fixtures/02/60_linecars_8001_d1/d2.json，2026-10-21 白天抓取）：
 *   { id, areaid, vehicleid, line:8001, biztype:1|2, iostatus, sid, sno, gpslat, gpslon,
 *     time, createdAt, bugtag:"hz008", fromSys, currentTime, createTime }
 * 注意 gpslat 是**经度**（118.32）、gpslon 是**纬度**（29.83）。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createDadao02Adapter } from "../../src/providers/dadao02.ts";
import type { AdapterConfig } from "../../src/adapter.ts";
import { createFixtureFetch, createTestContext } from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE_URL = "http://app.ahxdbus.cn/api";

function routesWithVehicles(): FixtureRoute[] {
  return [
    {
      name: "token",
      match: /bus\/index\/getToken/,
      reply: { file: "fixtures/02/00_token.json" },
    },
    {
      name: "area-lines",
      match: /line\/get\/areaCode/,
      reply: { file: "fixtures/02/02_lines_341004.json" },
    },
    {
      name: "line-cars-d1",
      match: (url) => url.includes("lineCars") && url.includes("direction=1"),
      reply: { file: "fixtures/02/60_linecars_8001_d1.json" },
    },
    {
      name: "line-cars-d2",
      match: (url) => url.includes("lineCars") && url.includes("direction=2"),
      reply: { file: "fixtures/02/60_linecars_8001_d2.json" },
    },
  ];
}

function makeAdapter() {
  const fixtureFetch = createFixtureFetch(routesWithVehicles());
  const config: AdapterConfig = { company: "02", baseUrl: BASE_URL, fetchImpl: fixtureFetch.fetch };
  return { adapter: createDadao02Adapter(config), fixtureFetch };
}

test("02 getVehicles 上行：gpslat=经度 / gpslon=纬度 不再被丢弃，并映射 sno→stopIndex、bugtag→plate", async () => {
  const { adapter, fixtureFetch } = makeAdapter();
  const ctx = createTestContext(fixtureFetch);

  const vehicles = await adapter.getVehicles("137", 0, ctx);
  assert.equal(vehicles.length, 1, "白天有车时必须解析出 1 辆（历史 bug：坐标互换导致 0 辆）");

  const vehicle = vehicles[0]!;
  assert.equal(vehicle.company, "02");
  assert.equal(vehicle.direction, 0);
  assert.equal(vehicle.id, "2925");
  assert.equal(vehicle.plate, "hz008");
  assert.equal(vehicle.stopIndex, 3);
  // 黄山一带：lng 118.3 / lat 29.83（fixture 抓取时车辆在移动，用范围而不是固定值）
  assert.ok(vehicle.point.lng > 118 && vehicle.point.lng < 119, `lng=${vehicle.point.lng}`);
  assert.ok(vehicle.point.lat > 29 && vehicle.point.lat < 30, `lat=${vehicle.point.lat}`);
  assert.ok(Math.abs(vehicle.point.lng - 118.32) < 0.02, `lng 应在徽州区附近，实际 ${vehicle.point.lng}`);
  assert.ok(Math.abs(vehicle.point.lat - 29.83) < 0.02, `lat 应在徽州区附近，实际 ${vehicle.point.lat}`);

  const urls = fixtureFetch.urls(/lineCars/);
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /lineCode=8001/);
  assert.match(urls[0]!, /direction=1/);
});

test("02 getVehicles 下行：direction 0/1 映射到源站 1/2，坐标同样是 lng/lat 正确顺序", async () => {
  const { adapter, fixtureFetch } = makeAdapter();
  const ctx = createTestContext(fixtureFetch);

  const vehicles = await adapter.getVehicles("137", 1, ctx);
  assert.equal(vehicles.length, 1);

  const vehicle = vehicles[0]!;
  assert.equal(vehicle.direction, 1);
  assert.equal(vehicle.id, "2941");
  assert.equal(vehicle.plate, "hz045");
  assert.equal(vehicle.stopIndex, 7);
  assert.ok(vehicle.point.lng > 118 && vehicle.point.lng < 119);
  assert.ok(vehicle.point.lat > 29 && vehicle.point.lat < 30);

  const urls = fixtureFetch.urls(/lineCars/);
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /direction=2/);
});
