#!/usr/bin/env node
/// 历史统计：分层收缩、observed 阈值、异常样本过滤、模型结构。
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildDwellStats, buildEtaModel, buildSegmentStats } from "../src/prediction/model.ts";
import type { DwellSample, SegmentSample } from "../src/prediction/types.ts";

import { syntheticLine } from "./helpers/synthetic-line.ts";

const DEPARTED_AT = Date.parse("2026-10-28T10:05:00+08:00"); // 周三 10:05 → bucket 20

function segment(
  fromIdx: number,
  runS: number,
  overrides: Partial<SegmentSample> = {},
): SegmentSample {
  return {
    company: "01",
    lineId: "TEST1",
    direction: 0,
    fromIdx,
    serviceDate: "2026-10-28",
    dayType: "weekday",
    bucket: 20,
    departedAt: DEPARTED_AT,
    runS,
    distM: 1300,
    flags: [],
    ...overrides,
  };
}

test("段统计：单样本向同线父级收缩，n≥20 标记 observed", () => {
  const samples: SegmentSample[] = [];
  // 同线其它段的稳定样本，构成每公里父级（约 123 s/km）
  for (let index = 0; index < 50; index += 1) samples.push(segment(2, 160));
  // 目标段只有 1 条极端样本（600s），不应被直接采信
  samples.push(segment(1, 600));

  const stats = buildSegmentStats(samples);
  const target = stats.find((stat) => stat.fromIdx === 1);
  assert.ok(target, "目标段应有统计");
  assert.equal(target.n, 1);
  assert.equal(target.source, "shrunk");
  assert.ok(target.p50S < 250, `收缩后 p50=${target.p50S.toFixed(1)}s，应远小于 600s`);
  assert.ok(target.p50S > 120, `收缩后 p50=${target.p50S.toFixed(1)}s，不应低于父级`);
  assert.ok(target.p85S > target.p50S);
  assert.ok(target.p95S > target.p85S);

  const parent = stats.find((stat) => stat.fromIdx === 2);
  assert.ok(parent);
  assert.equal(parent.n, 50);
  assert.equal(parent.source, "observed");
  assert.ok(Math.abs(parent.p50S - 160) < 15, `父级 p50=${parent.p50S.toFixed(1)}s`);
});

test("段统计：run_outlier / 非正样本被剔除", () => {
  const samples = [
    segment(1, 120),
    segment(1, 130),
    segment(1, 9000, { flags: ["run_outlier"] }),
    segment(1, 0),
    segment(1, -5),
  ];
  const stats = buildSegmentStats(samples);
  const target = stats.find((stat) => stat.fromIdx === 1);
  assert.ok(target);
  assert.equal(target.n, 2);
});

test("段统计：不同日期类型分开统计", () => {
  const samples = [segment(1, 120), segment(1, 400, { dayType: "weekend" })];
  const stats = buildSegmentStats(samples);
  const weekday = stats.find((stat) => stat.fromIdx === 1 && stat.dayType === "weekday");
  const weekend = stats.find((stat) => stat.fromIdx === 1 && stat.dayType === "weekend");
  assert.ok(weekday);
  assert.ok(weekend);
  assert.ok(weekend.p50S > weekday.p50S);
});

test("停站统计：长停被剔除，单样本向线路收缩", () => {
  const samples: DwellSample[] = [];
  for (let index = 0; index < 30; index += 1) {
    samples.push({
      company: "01",
      lineId: "TEST1",
      direction: 0,
      stationIdx: 2,
      serviceDate: "2026-10-28",
      dayType: "weekday",
      bucket: 20,
      dwellS: 20,
      flags: [],
    });
  }
  samples.push({
    company: "01",
    lineId: "TEST1",
    direction: 0,
    stationIdx: 3,
    serviceDate: "2026-10-28",
    dayType: "weekday",
    bucket: 20,
    dwellS: 45,
    flags: [],
  });
  samples.push({
    company: "01",
    lineId: "TEST1",
    direction: 0,
    stationIdx: 3,
    serviceDate: "2026-10-28",
    dayType: "weekday",
    bucket: 20,
    dwellS: 1500,
    flags: ["long_stop"],
  });

  const stats = buildDwellStats(samples);
  const observed = stats.find((stat) => stat.stationIdx === 2);
  assert.ok(observed);
  assert.equal(observed.n, 30);
  assert.equal(observed.source, "observed");
  assert.ok(Math.abs(observed.p50S - 20) < 3);

  const shrunk = stats.find((stat) => stat.stationIdx === 3);
  assert.ok(shrunk);
  assert.equal(shrunk.n, 1);
  assert.equal(shrunk.source, "shrunk");
  assert.ok(shrunk.p50S < 40, `收缩后 p50=${shrunk.p50S.toFixed(1)}s`);
});

test("ETA 模型：线路键、站序/进度、段与停站结构", () => {
  const geometry = syntheticLine();
  const segmentStats = buildSegmentStats([segment(1, 160), segment(2, 170), segment(3, 180)]);
  const dwellStats = buildDwellStats([
    {
      company: "01",
      lineId: "TEST1",
      direction: 0,
      stationIdx: 2,
      serviceDate: "2026-10-28",
      dayType: "weekday",
      bucket: 20,
      dwellS: 25,
      flags: [],
    },
  ]);
  const model = buildEtaModel([geometry], segmentStats, dwellStats, "2026-10-28T00:00:00.000Z");
  const line = model.lines["01:TEST1:0"];
  assert.ok(line, "模型应包含 01:TEST1:0");
  assert.deepEqual(line.stationIdx, [1, 2, 3, 4]);
  assert.equal(line.stationProgress.length, 4);
  assert.equal(line.segments.length, 3);
  assert.equal(line.dwell.length, 4);
  assert.ok(line.fallbackPerKmS > 50 && line.fallbackPerKmS < 400, `fallbackPerKmS=${line.fallbackPerKmS}`);
  assert.ok(line.fallbackDwellS >= 1);
  const bucketStat = line.segments[0]!.stats.weekday[20];
  assert.ok(bucketStat, "第一个段在 weekday#20 应有统计");
  assert.equal(bucketStat![3], 1);
  assert.ok(line.dwell[1]!.stats.weekday[20], "第二站应有停站统计");
});
