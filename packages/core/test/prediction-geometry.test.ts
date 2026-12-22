#!/usr/bin/env node
/// 线路几何：站序里程、投影、方位角、缺坐标插值。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  bearingAtProgress,
  buildLineGeometry,
  projectOnLine,
  stationArrayIndex,
  stationIndexAtProgress,
} from "../src/prediction/geometry.ts";

import { pointAt, syntheticLine } from "./helpers/synthetic-line.ts";

test("合成线：可用、4 站 3 段、里程单调且末站落在终点", () => {
  const geometry = syntheticLine();
  assert.equal(geometry.usable, true);
  assert.equal(geometry.stations.length, 4);
  assert.equal(geometry.segments.length, 3);
  assert.ok(geometry.totalM > 3800 && geometry.totalM < 3950, `totalM=${geometry.totalM}`);
  let previous = -1;
  for (const station of geometry.stations) {
    assert.ok(station.progressM >= previous, "站序里程必须单调");
    previous = station.progressM;
  }
  assert.ok(geometry.stations[0]!.progressM < 10);
  assert.ok(Math.abs(geometry.stations[3]!.progressM - geometry.totalM) < 10);
  // 中间站在走向的 1/3、2/3 处（1300m、2600m）
  const second = geometry.stations[1]!.progressM / geometry.totalM;
  assert.ok(Math.abs(second - 1300 / 3866) < 0.01, `station2 ratio=${second.toFixed(4)}`);
  const segmentSum = geometry.segments.reduce((sum, segment) => sum + segment.distM, 0);
  assert.ok(Math.abs(segmentSum - (geometry.totalM - geometry.stations[0]!.progressM)) < 1);
});

test("投影：线上点距离近、进度正确；北偏 100m 的点离线约 100m", () => {
  const geometry = syntheticLine();
  const onLine = projectOnLine(geometry, pointAt(1300));
  assert.ok(onLine);
  assert.ok(onLine.distM < 5, `distM=${onLine.distM}`);
  assert.ok(Math.abs(onLine.progressM - geometry.stations[1]!.progressM) < 5);

  const offline = projectOnLine(geometry, pointAt(1300, 100));
  assert.ok(offline);
  assert.ok(offline.distM > 85 && offline.distM < 115, `distM=${offline.distM}`);
  assert.ok(Math.abs(offline.progressM - onLine.progressM) < 5);
});

test("切线方位角：东西向直线为 90°，与进度无关", () => {
  const geometry = syntheticLine();
  for (const progress of [0, geometry.totalM / 2, geometry.totalM]) {
    const bearing = bearingAtProgress(geometry, progress);
    assert.ok(bearing !== null);
    assert.ok(Math.abs((bearing! - 90 + 360) % 360) < 1, `bearing=${bearing}`);
  }
});

test("进度 → 站下标 / 站序 → 数组下标", () => {
  const geometry = syntheticLine();
  const p2 = geometry.stations[1]!.progressM;
  assert.equal(stationIndexAtProgress(geometry, p2 + 10), 1);
  assert.equal(stationIndexAtProgress(geometry, 0), 0);
  assert.equal(stationArrayIndex(geometry, 3), 2);
  assert.equal(stationArrayIndex(geometry, 99), -1);
});

test("缺站点坐标但有走向：按站序插值并标记 interpolated，仍可用", () => {
  const geometry = syntheticLine({ noStationCoords: true });
  assert.equal(geometry.usable, true);
  assert.ok(geometry.flags.some((flag) => flag.startsWith("interpolated_stations=")));
  assert.ok(geometry.stations.every((station) => station.geom !== "projected"));
  let previous = -1;
  for (const station of geometry.stations) {
    assert.ok(station.progressM >= previous);
    previous = station.progressM;
  }
});

test("既无走向也无坐标：不可用，返回 geometry=none", () => {
  const geometry = buildLineGeometry({
    company: "01",
    lineId: "X",
    direction: 1,
    name: "空线",
    stations: [
      { name: "A", seq: 1, point: { lng: 0, lat: 0 }, noCoord: true },
      { name: "B", seq: 2, point: { lng: 0, lat: 0 }, noCoord: true },
    ],
    polyline: [],
  });
  assert.equal(geometry.usable, false);
  assert.ok(geometry.flags.includes("geometry=none"));
  assert.equal(geometry.stations.length, 0);
});
