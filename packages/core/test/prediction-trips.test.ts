#!/usr/bin/env node
/// 行程重建：HMM 平滑单调、停站检测、段样本、调车（GPS 与线路对不上）判定。
import { test } from "node:test";
import assert from "node:assert/strict";

import type { ObservationInput } from "../src/prediction/types.ts";
import { matchObservations, reconstructTrips } from "../src/prediction/trips.ts";

import {
  pointAt,
  rideFrames,
  syntheticLine,
  SYNTH_STATION_PROGRESS,
  SYNTH_TOTAL_M,
} from "./helpers/synthetic-line.ts";

function observationsFromFrames(
  frames: Array<{ ts: number; point: { lng: number; lat: number } }>,
  vehicleKey = "v1",
  company: ObservationInput["company"] = "01",
): ObservationInput[] {
  return frames.map((frame, index) => ({
    ts: frame.ts,
    company,
    lineId: "TEST1",
    direction: 0,
    vehicleKey,
    point: frame.point,
    id: index + 1,
  }));
}

test("完整行程：4 站全过、3 段样本、中间站有停站", () => {
  const geometry = syntheticLine();
  const observations = observationsFromFrames(rideFrames());
  const trips = reconstructTrips(observations, geometry, { hmm: true });
  assert.equal(trips.length, 1, `trips=${trips.length}`);

  const trip = trips[0]!;
  assert.equal(trip.status, "complete");
  assert.equal(trip.stationTimes.length, 4);
  for (const station of trip.stationTimes) assert.ok(station.arrivedAt !== null, `station ${station.index} 未到达`);
  assert.equal(trip.segments.length, 3);
  for (const segment of trip.segments) {
    assert.ok(segment.runS > 0, `segment ${segment.fromIdx}→${segment.toIdx} runS=${segment.runS}`);
    assert.ok(!segment.flags.includes("run_outlier"));
  }

  const dwellStation = trip.stationTimes[1]!;
  assert.ok(dwellStation.flags.includes("dwell"), `flags=${dwellStation.flags.join(",")}`);
  const dwellS = (dwellStation.departedAt! - dwellStation.arrivedAt!) / 1000;
  assert.ok(dwellS >= 25 && dwellS <= 120, `dwellS=${dwellS}`);

  let previous = -Infinity;
  for (const frame of trip.frames) {
    assert.ok(frame.progressM >= previous, "平滑后进度必须单调");
    previous = frame.progressM;
  }
  assert.ok(Math.abs(trip.frames[trip.frames.length - 1]!.progressM - SYNTH_TOTAL_M) < 120);
});

test("离线（调车）：GPS 全线偏离 2km，标记 deadhead 并从统计中排除", () => {
  const geometry = syntheticLine();
  const observations = observationsFromFrames(rideFrames({ offsetNorthM: 2000 }));
  const matched = matchObservations(observations, geometry);
  assert.ok(matched.every((item) => item.offRoute), "所有观测都应判为离线");
  assert.ok(matched.every((item) => item.flags.includes("off_route")));

  const trips = reconstructTrips(observations, geometry, { hmm: true });
  assert.ok(trips.length > 0, "离线数据也应留下可审计的行程记录");
  for (const trip of trips) {
    assert.equal(trip.status, "deadhead");
    assert.ok(trip.flags.includes("excluded_from_stats"));
  }
});

test("超过最大间隔：拆成两段行程", () => {
  const geometry = syntheticLine();
  const first = rideFrames({ stepM: 400, stepS: 30, dwellAtM: 0 });
  const firstHalf = first.slice(0, Math.ceil(first.length / 2));
  const secondHalf = first.slice(Math.ceil(first.length / 2)).map((frame, index) => ({
    ts: first[first.length - 1]!.ts + 10 * 60_000 + index * 30_000,
    point: first[Math.ceil(first.length / 2) + index]!.point,
  }));
  const observations = observationsFromFrames([...firstHalf, ...secondHalf]);
  const trips = reconstructTrips(observations, geometry, { hmm: true, maxGapMs: 120_000 });
  assert.ok(trips.length >= 2, `trips=${trips.length}`);
});

test("县乡线路：800m 走向偏差不算调车，明显远离（3km）仍判 deadhead", () => {
  const geometry = syntheticLine({ company: "08" });
  const near = observationsFromFrames(rideFrames({ offsetNorthM: 900 }), "v1", "08");
  assert.ok(matchObservations(near, geometry).every((item) => item.offRoute), "900m 应超过离线阈值");
  const nearTrips = reconstructTrips(near, geometry, { hmm: true });
  assert.equal(nearTrips.length, 1);
  assert.notEqual(nearTrips[0]!.status, "deadhead");
  assert.ok(!nearTrips[0]!.flags.includes("excluded_from_stats"));

  const far = observationsFromFrames(rideFrames({ offsetNorthM: 3000 }), "v2", "08");
  const farTrips = reconstructTrips(far, geometry, { hmm: true });
  assert.ok(farTrips.length > 0);
  for (const trip of farTrips) {
    assert.equal(trip.status, "deadhead");
    assert.ok(trip.flags.includes("excluded_from_stats"));
  }
});

test("半路起车：起点之前的站标 before_start，不产生 0 秒段", () => {
  const geometry = syntheticLine();
  const startTs = Date.parse("2026-10-28T08:00:00+08:00");
  const observations = observationsFromFrames(
    Array.from({ length: 7 }, (_, index) => ({
      ts: startTs + index * 30_000,
      point: pointAt(Math.min(SYNTH_STATION_PROGRESS[2] + index * 200, SYNTH_TOTAL_M)),
    })),
  );
  const trips = reconstructTrips(observations, geometry, { hmm: true });
  assert.ok(trips.length >= 1);
  const trip = trips[0]!;
  const beforeStart = trip.stationTimes.filter((station) => station.flags.includes("before_start"));
  assert.ok(beforeStart.length >= 2, `before_start=${beforeStart.length}`);
  for (const station of beforeStart) assert.equal(station.arrivedAt, null);
  for (const segment of trip.segments) assert.ok(segment.runS > 0, `runS=${segment.runS} @${segment.fromIdx}`);
});

test("无几何线路：直接返回空结果，不抛异常", () => {
  const geometry = syntheticLine({ polyline: false, noStationCoords: true });
  assert.equal(geometry.usable, false);
  const trips = reconstructTrips([], geometry);
  assert.deepEqual(trips, []);
});
