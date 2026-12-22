#!/usr/bin/env node
/// ETA：蒙特卡洛预测、已到达、pace/实时速度影响、三个基线。
import { test } from "node:test";
import assert from "node:assert/strict";

import { buildEtaModel } from "../src/prediction/model.ts";
import {
  baselineConstantSpeed,
  baselineHistory,
  baselineLastSpeed,
  estimateEta,
  estimatePace,
} from "../src/prediction/eta.ts";
import type { EtaModel } from "../src/prediction/types.ts";

import { syntheticLine } from "./helpers/synthetic-line.ts";

const NOW = Date.parse("2026-10-28T10:05:00+08:00");

const model: EtaModel = buildEtaModel([syntheticLine()], [], [], "2026-10-28T00:00:00.000Z");
const lineModel = model.lines["01:TEST1:0"]!;

function predict(targetStationIdx: number, overrides: Partial<Parameters<typeof estimateEta>[1]> = {}) {
  const result = estimateEta(lineModel, {
    currentProgressM: 0,
    targetStationIdx,
    now: NOW,
    samples: 600,
    seed: 42,
    ...overrides,
  });
  assert.ok(result, "应有预测结果");
  return result;
}

test("无历史统计时回退到每公里默认速度，且随站数递增", () => {
  const second = predict(2);
  assert.equal(second.basis, "history_line_fallback");
  assert.ok(second.flags.includes("low_samples"));
  // 1300m ÷ 22km/h ≈ 213s
  assert.ok(second.p50S > 180 && second.p50S < 250, `p50=${second.p50S}`);

  const third = predict(3);
  const fourth = predict(4);
  assert.ok(third.p50S > second.p50S, `${third.p50S} 应大于 ${second.p50S}`);
  assert.ok(fourth.p50S > third.p50S, `${fourth.p50S} 应大于 ${third.p50S}`);
  assert.ok(second.p80LowS <= second.p50S && second.p50S <= second.p80HighS);
  assert.ok(second.p90S >= second.p80HighS);
});

test("已到达目标站：返回 0 秒且标记 already_there", () => {
  const result = predict(4, { currentProgressM: lineModel.stationProgress[3]! });
  assert.equal(result.p50S, 0);
  assert.equal(result.basis, "already_there");
});

test("pace 直接缩放预测：1.5 / 0.7 的结果比约 2.14", () => {
  const slow = predict(3, { pace: 1.5 });
  const fast = predict(3, { pace: 0.7 });
  const ratio = slow.p50S / fast.p50S;
  assert.ok(ratio > 1.9 && ratio < 2.4, `ratio=${ratio.toFixed(2)}`);
});

test("实时速度偏低会拉长预测（上限 1.9 倍）", () => {
  const base = predict(3);
  const congestion = predict(3, { recentSpeedKmh: 10 });
  assert.ok(congestion.flags.includes("pace_speed"));
  const ratio = congestion.p50S / base.p50S;
  assert.ok(ratio > 1.6 && ratio < 2.1, `ratio=${ratio.toFixed(2)}`);
});

test("pace 估计：向 1 收缩、过滤异常比值", () => {
  assert.equal(estimatePace([]), 1);
  const normal = estimatePace([
    { actualS: 100, expectedS: 100 },
    { actualS: 110, expectedS: 100 },
  ]);
  assert.ok(normal > 1 && normal < 1.1, `pace=${normal}`);
  const filtered = estimatePace([
    { actualS: 1000, expectedS: 100 }, // 10 倍，过滤
    { actualS: 100, expectedS: 100 },
  ]);
  assert.ok(filtered < 1.05, `pace=${filtered}`);
});

test("基线 A/B/C 的数值口径", () => {
  assert.ok(Math.abs(baselineConstantSpeed(1000) - 163.6) < 0.5);
  assert.equal(baselineConstantSpeed(0), 0);
  assert.ok(Math.abs(baselineLastSpeed(2000, undefined) - 327.3) < 0.5);
  assert.ok(Math.abs(baselineLastSpeed(2000, 40) - 180) < 1);
  assert.ok(Math.abs(baselineLastSpeed(2000, 1) - 327.3) < 0.5, "过低速度应回退到常数速度");

  const history = baselineHistory(lineModel, 0, 4, "weekday", 20);
  assert.ok(history !== null);
  assert.ok(history! > 600 && history! < 750, `baselineHistory=${history}`);
  assert.equal(baselineHistory(lineModel, 0, 99, "weekday", 20), null);

  const eta = predict(4);
  assert.ok(Math.abs(eta.p50S - history!) / history! < 0.1, "MC 中位数应接近历史中位数");
});

test("未知目标站返回 null", () => {
  assert.equal(estimateEta(lineModel, { currentProgressM: 0, targetStationIdx: 99, now: NOW }), null);
});
