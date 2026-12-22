/**
 * ETA：历史分层 + 在线 pace 的蒙特卡洛预测，以及回测用的三个基线。
 * 只做计算，不读数据库；回测/在线服务把模型和当前进度传进来。
 */
import type { EtaLineModel, EtaModel, EtaPrediction, DayType } from "./types.ts";
import { dayTypeOf, localTimeParts } from "./time.ts";

const DEFAULT_SEGMENT_SD = 0.35;
const DEFAULT_DWELL_SD = 0.45;
const FALLBACK_SPEED_KMH = 22;

export interface EtaOptions {
  /** 当前沿线路进度（米） */
  currentProgressM: number;
  /** 目标站序（1 基，与 LineGeometry.stations[].index 一致） */
  targetStationIdx: number;
  /** 预测时刻（epoch ms），用于日期类型/时段 */
  now: number;
  dayType?: DayType;
  bucket?: number;
  /** 最近观测速度（km/h），用于实时 pace */
  recentSpeedKmh?: number;
  /** 已完成段的实际/历史比；1=正常 */
  pace?: number;
  samples?: number;
  seed?: number;
  /** 节假日覆盖表（date → dayType） */
  dayOverrides?: Readonly<Record<string, DayType>>;
}

interface RunSample {
  p50: number;
  sd: number;
  n: number;
  level: "bucket" | "neighbor" | "line";
}

interface DwellSample {
  p50: number;
  sd: number;
  n: number;
  level: "bucket" | "neighbor" | "line";
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rng: () => number): number {
  const u = Math.max(1e-9, rng());
  const v = Math.max(1e-9, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function combineNeighbor(
  line: EtaLineModel,
  kind: "seg" | "dwell",
  position: number,
  dayType: DayType,
  bucket: number,
): { p50: number; sd: number; n: number } | null {
  const buckets = [bucket - 1, bucket, bucket + 1].filter((value) => value >= 0 && value < 48);
  const samples: Array<{ p50: number; sd: number; n: number }> = [];
  if (kind === "seg") {
    const segment = line.segments[position];
    if (!segment) return null;
    for (const item of buckets) {
      const stat = segment.stats[dayType][item];
      if (stat) samples.push({ p50: stat[0], sd: stat[1], n: Math.max(1, stat[3]) });
    }
  } else {
    const station = line.dwell[position];
    if (!station) return null;
    for (const item of buckets) {
      const stat = station.stats[dayType][item];
      if (stat) samples.push({ p50: stat[0], sd: stat[1], n: Math.max(1, stat[2]) });
    }
  }
  if (samples.length === 0) return null;
  const totalN = samples.reduce((sum, sample) => sum + sample.n, 0);
  const p50 = samples.reduce((sum, sample) => sum + sample.p50 * sample.n, 0) / totalN;
  const sd = samples.reduce((sum, sample) => sum + sample.sd * sample.n, 0) / totalN;
  return { p50, sd, n: totalN };
}

function segmentRunSample(line: EtaLineModel, position: number, dayType: DayType, bucket: number): RunSample {
  const segment = line.segments[position];
  if (!segment) {
    return { p50: 100, sd: DEFAULT_SEGMENT_SD, n: 0, level: "line" };
  }
  const exact = segment.stats[dayType][bucket];
  if (exact) {
    return { p50: exact[0], sd: Math.max(0.08, exact[1]), n: exact[3], level: "bucket" };
  }
  const neighbor = combineNeighbor(line, "seg", position, dayType, bucket);
  if (neighbor) {
    return {
      p50: neighbor.p50,
      sd: Math.max(0.08, neighbor.sd),
      n: neighbor.n,
      level: "neighbor",
    };
  }
  return {
    p50: Math.max(10, (line.fallbackPerKmS * segment.distM) / 1000),
    sd: 0.5,
    n: 0,
    level: "line",
  };
}

function dwellSample(line: EtaLineModel, position: number, dayType: DayType, bucket: number): DwellSample {
  const exact = line.dwell[position]?.stats[dayType][bucket];
  if (exact) {
    return { p50: Math.max(1, exact[0]), sd: Math.max(0.08, exact[1]), n: exact[2], level: "bucket" };
  }
  const neighbor = combineNeighbor(line, "dwell", position, dayType, bucket);
  if (neighbor) {
    return { p50: Math.max(1, neighbor.p50), sd: Math.max(0.08, neighbor.sd), n: neighbor.n, level: "neighbor" };
  }
  return { p50: Math.max(1, line.fallbackDwellS), sd: DEFAULT_DWELL_SD, n: 0, level: "line" };
}

function sampleRun(sample: RunSample, rng: () => number): number {
  const p50 = Math.max(1, sample.p50);
  const value = Math.exp(Math.log(p50) + sample.sd * normal(rng));
  return clamp(value, p50 * 0.5, p50 * 4.5);
}

function sampleDwell(sample: DwellSample, rng: () => number): number {
  const p50 = Math.max(1, sample.p50);
  const value = Math.exp(Math.log(p50) + sample.sd * normal(rng));
  return clamp(value, 0, Math.min(900, p50 * 5));
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * clamp(q, 0, 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** 已完成段的 pace：实际/历史，向 1 收缩（k=2），并夹在合理范围。 */
export function estimatePace(
  completed: Array<{ actualS: number; expectedS: number }>,
  k = 2,
): number {
  const valid = completed.filter(
    (item) => item.actualS > 0 && item.expectedS > 0 && item.actualS / item.expectedS >= 0.4 && item.actualS / item.expectedS <= 2.5,
  );
  if (valid.length === 0) return 1;
  const actual = valid.reduce((sum, item) => sum + item.actualS, 0);
  const expected = valid.reduce((sum, item) => sum + item.expectedS, 0);
  const ratio = actual / expected;
  return clamp((ratio * valid.length + 1 * k) / (valid.length + k), 0.7, 1.5);
}

export function estimateEta(model: EtaLineModel, options: EtaOptions): EtaPrediction | null {
  const targetPos = model.stationIdx.indexOf(options.targetStationIdx);
  if (targetPos < 0) return null;
  const targetProgress = model.stationProgress[targetPos] ?? 0;
  const currentProgress = clamp(options.currentProgressM, 0, model.totalM);
  let currentPos = 0;
  for (let i = 0; i < model.stationProgress.length; i += 1) {
    if ((model.stationProgress[i] ?? 0) <= currentProgress + 1) currentPos = i;
    else break;
  }
  const stopsAhead = targetPos - currentPos;
  if (stopsAhead <= 0 && targetProgress - currentProgress <= 30) {
    return {
      p50S: 0,
      p80LowS: 0,
      p80HighS: 0,
      p90S: 0,
      basis: "already_there",
      flags: [],
      stopsAhead: Math.max(0, stopsAhead),
    };
  }

  const local = localTimeParts(options.now);
  const dayType = options.dayType ?? dayTypeOf(options.now, options.dayOverrides ?? {});
  const bucket = options.bucket ?? local.bucket;
  const basePace = clamp(options.pace ?? 1, 0.65, 1.6);
  let runtimePace = basePace;
  const flags: string[] = [];
  if (options.recentSpeedKmh !== undefined && options.recentSpeedKmh > 1) {
    const expectedKmh = lineExpectedKmh(model);
    const factor = clamp(expectedKmh / options.recentSpeedKmh, 0.6, 1.9);
    runtimePace = clamp(basePace * factor, 0.6, 2.1);
    flags.push("pace_speed");
  }

  const samples = Math.max(50, Math.min(2000, options.samples ?? 500));
  const rng = mulberry32(options.seed ?? ((options.now ^ 0x9e3779b9) >>> 0));
  const durations: number[] = [];
  let usedBucket = 0;
  let usedLine = 0;

  for (let sampleIndex = 0; sampleIndex < samples; sampleIndex += 1) {
    let seconds = 0;
    for (let pos = currentPos; pos < targetPos; pos += 1) {
      const fromProgress = model.stationProgress[pos] ?? 0;
      const toProgress = model.stationProgress[pos + 1] ?? fromProgress;
      const distM = Math.max(1, (model.segments[pos]?.distM ?? toProgress - fromProgress));
      let fraction = 1;
      if (pos === currentPos) {
        const start = Math.max(currentProgress, fromProgress);
        fraction = clamp((toProgress - start) / Math.max(1, toProgress - fromProgress), 0.02, 1);
      }
      const run = segmentRunSample(model, pos, dayType, bucket);
      if (run.level === "bucket" || run.level === "neighbor") usedBucket += 1;
      else usedLine += 1;
      seconds += sampleRun(run, rng) * fraction * runtimePace;

      if (pos + 1 < targetPos) {
        const dwell = dwellSample(model, pos + 1, dayType, bucket);
        seconds += sampleDwell(dwell, rng) * Math.min(1, 0.5 + fraction * 0.5);
      }
    }
    durations.push(seconds);
  }

  durations.sort((a, b) => a - b);
  const p50 = percentile(durations, 0.5);
  const p80Low = percentile(durations, 0.1);
  const p80High = percentile(durations, 0.9);
  const p90 = percentile(durations, 0.95);
  const lowSamples = usedBucket === 0;
  if (lowSamples) flags.push("low_samples");
  if (p50 > 45 * 60) flags.push("too_far");
  if (targetProgress - currentProgress > 45_000) flags.push("too_far");

  return {
    p50S: Math.round(p50),
    p80LowS: Math.round(p80Low),
    p80HighS: Math.round(p80High),
    p90S: Math.round(p90),
    basis: usedBucket > 0 ? "history_bucket" : "history_line_fallback",
    flags,
    stopsAhead: Math.max(0, stopsAhead),
  };
}

function lineExpectedKmh(model: EtaLineModel): number {
  if (!Number.isFinite(model.fallbackPerKmS) || model.fallbackPerKmS <= 0) return FALLBACK_SPEED_KMH;
  return clamp(3600 / model.fallbackPerKmS, 8, 60);
}

/** 基线 A：剩余距离 / 常数速度。 */
export function baselineConstantSpeed(remainingM: number, speedKmh = FALLBACK_SPEED_KMH): number {
  if (remainingM <= 0) return 0;
  return (remainingM / 1000 / Math.max(1, speedKmh)) * 3600;
}

/** 基线 B：最后观测速度直线外推；速度过低时回退到常数速度。 */
export function baselineLastSpeed(remainingM: number, speedKmh: number | undefined): number {
  if (remainingM <= 0) return 0;
  if (!speedKmh || speedKmh < 3) return baselineConstantSpeed(remainingM);
  return (remainingM / 1000 / clamp(speedKmh, 3, 80)) * 3600;
}

/** 基线 C：不用实时状态，纯历史段中位数 + 停站中位数。 */
export function baselineHistory(
  model: EtaLineModel,
  currentProgressM: number,
  targetStationIdx: number,
  dayType: DayType,
  bucket: number,
): number | null {
  const targetPos = model.stationIdx.indexOf(targetStationIdx);
  if (targetPos < 0) return null;
  let currentPos = 0;
  for (let i = 0; i < model.stationProgress.length; i += 1) {
    if ((model.stationProgress[i] ?? 0) <= currentProgressM + 1) currentPos = i;
    else break;
  }
  if (targetPos <= currentPos) return 0;
  let seconds = 0;
  for (let pos = currentPos; pos < targetPos; pos += 1) {
    const fromProgress = model.stationProgress[pos] ?? 0;
    const toProgress = model.stationProgress[pos + 1] ?? fromProgress;
    const fraction =
      pos === currentPos
        ? clamp((toProgress - Math.max(currentProgressM, fromProgress)) / Math.max(1, toProgress - fromProgress), 0.02, 1)
        : 1;
    seconds += segmentRunSample(model, pos, dayType, bucket).p50 * fraction;
    if (pos + 1 < targetPos) seconds += dwellSample(model, pos + 1, dayType, bucket).p50;
  }
  return seconds;
}

/** 从模型里找目标站位置；找不到返回 -1。 */
export function stationPosition(model: EtaLineModel, stationIdx: number): number {
  return model.stationIdx.indexOf(stationIdx);
}
