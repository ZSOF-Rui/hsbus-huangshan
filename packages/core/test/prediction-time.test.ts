#!/usr/bin/env node
/// 时间分桶：一律按 Asia/Shanghai，不依赖机器时区。
import { test } from "node:test";
import assert from "node:assert/strict";

import { bucketLabel, dayTypeOf, localDateOf, localTimeParts } from "../src/prediction/time.ts";

test("UTC → 上海本地时间：跨日与半小时桶", () => {
  const midnight = localTimeParts("2026-10-27T16:00:00Z");
  assert.equal(midnight.date, "2026-10-28");
  assert.equal(midnight.minutes, 0);
  assert.equal(midnight.bucket, 0);
  assert.equal(midnight.weekday, 3);

  const half = localTimeParts("2026-10-27T16:30:00Z");
  assert.equal(half.date, "2026-10-28");
  assert.equal(half.minutes, 30);
  assert.equal(half.bucket, 1);

  const endOfDay = localTimeParts("2026-10-28T15:59:00Z");
  assert.equal(endOfDay.date, "2026-10-28");
  assert.equal(endOfDay.bucket, 47);

  assert.equal(localDateOf("2026-10-27T15:59:59Z"), "2026-10-27");
});

test("日期类型：工作日/周末/节假日覆盖表", () => {
  assert.equal(dayTypeOf("2026-10-28T09:00:00+08:00"), "weekday");
  assert.equal(dayTypeOf("2026-10-31T09:00:00+08:00"), "weekend");
  assert.equal(dayTypeOf("2026-10-31T09:00:00+08:00", { "2026-10-31": "holiday" }), "holiday");
  assert.equal(dayTypeOf("2026-10-28T09:00:00+08:00", { "2026-10-28": "weekday" }), "weekday");
  assert.equal(dayTypeOf("2026-10-28T09:00:00+08:00", { "2026-10-28": "bogus" as never }), "weekday");
});

test("时段标签：整点、半点、越界钳制", () => {
  assert.equal(bucketLabel(0), "00:00");
  assert.equal(bucketLabel(1), "00:30");
  assert.equal(bucketLabel(20), "10:00");
  assert.equal(bucketLabel(47), "23:30");
  assert.equal(bucketLabel(-5), "00:00");
  assert.equal(bucketLabel(99), "23:30");
});
