#!/usr/bin/env node
/// 注意：本文件是 TypeScript，Node 22.6+ 的 type stripping 可直接运行（`node --test`）。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  bd09ToGcj02,
  gcj02ToBd09,
  gcj02ToWgs84,
  haversineMeters,
  isValidPoint,
  outOfChina,
  parsePoint,
  wgs84ToGcj02,
} from "../src/coord.ts";

const HUANGSHAN = { lng: 118.317133, lat: 29.723817 };

test("bd09 → gcj02：用 02 徽安行站点的双坐标做真值校验", () => {
  // 证据：02 源站实测样本 137 路「城北站」
  // GCJ-02: longitude=118.32497, latitude=29.83221
  // BD-09 : bdlog=118.33137194530785, bdlat=29.838550105920632
  const gcj = bd09ToGcj02({ lng: 118.33137194530785, lat: 29.838550105920632 });
  const distance = haversineMeters(gcj, { lng: 118.32497, lat: 29.83221 });
  assert.ok(distance < 100, `bd09→gcj02 误差 ${distance.toFixed(1)}m 过大`);
  assert.ok(Math.abs(gcj.lng - 118.32497) < 0.002, `lng=${gcj.lng}`);
  assert.ok(Math.abs(gcj.lat - 29.83221) < 0.002, `lat=${gcj.lat}`);
});

test("gcj02 ↔ bd09 往返误差可忽略", () => {
  const back = bd09ToGcj02(gcj02ToBd09(HUANGSHAN));
  assert.ok(haversineMeters(back, HUANGSHAN) < 1, "往返误差应小于 1m");
});

test("gcj02 ↔ wgs84 往返误差可忽略", () => {
  const back = gcj02ToWgs84(wgs84ToGcj02(HUANGSHAN));
  assert.ok(haversineMeters(back, HUANGSHAN) < 1.5, "往返误差应小于 1.5m");
});

test("wgs84 → gcj02 偏移量符合黄山地区量级（数百米）", () => {
  const gcj = wgs84ToGcj02(HUANGSHAN);
  const offset = haversineMeters(gcj, HUANGSHAN);
  assert.ok(offset > 100 && offset < 1200, `偏移 ${offset.toFixed(0)}m 不符合国内 GCJ 偏移量级`);
});

test("境外坐标不做偏移", () => {
  const tokyo = { lng: 139.767, lat: 35.681 };
  assert.equal(outOfChina(tokyo), true);
  assert.deepEqual(wgs84ToGcj02(tokyo), tokyo);
  assert.deepEqual(bd09ToGcj02(tokyo), tokyo);
});

test("isValidPoint / parsePoint 清洗脏坐标", () => {
  assert.equal(isValidPoint({ lng: 0, lat: 0 }), false);
  assert.equal(isValidPoint({ lng: Number.NaN, lat: 29 }), false);
  assert.equal(isValidPoint({ lng: 118.3, lat: 29.7 }), true);
  assert.equal(isValidPoint(undefined), false);
  assert.deepEqual(parsePoint("118.3", "29.7"), { lng: 118.3, lat: 29.7 });
  assert.equal(parsePoint("", ""), null);
  assert.equal(parsePoint(null, undefined), null);
});
