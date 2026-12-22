/**
 * 历史层：段运行/停站时间的分层对数正态统计 + 向父级收缩。
 *
 * 样本少时不直接相信单段中位数，而是向「同段全天 → 同线每公里 → 同公司 → 全市」收缩；
 * 输出既落 SQLite，也组装成后续 ETA 用的紧凑 JSON 模型。
 */
import type { CompanyId, Direction } from "../types.ts";
import type { LineGeometry } from "./geometry.ts";
import { dayTypeOf, bucketLabel } from "./time.ts";
import type {
  DayType,
  DwellSample,
  DwellStat,
  EtaLineModel,
  EtaModel,
  ModelDwell,
  ModelSegment,
  SegmentSample,
  SegmentStat,
} from "./types.ts";

export const DAY_TYPES: readonly DayType[] = ["weekday", "weekend", "holiday"];
const SHRINK_K = 8;
const MIN_OBSERVED_N = 20;
const DEFAULT_SD = 0.35;

export function geometryKey(company: string, lineId: string, direction: number): string {
  return `${company}:${lineId}:${direction}`;
}

export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function meanSd(values: number[]): { mean: number; sd: number } {
  if (values.length === 0) return { mean: 0, sd: DEFAULT_SD };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (values.length < 2) return { mean, sd: DEFAULT_SD };
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return { mean, sd: Math.sqrt(Math.max(variance, 0.01)) };
}

interface Group {
  values: number[];
  distM: number[];
  n: number;
}

function groupKey(...parts: Array<string | number>): string {
  return parts.join("|");
}

function addSample(map: Map<string, Group>, key: string, value: number, distM: number): void {
  let group = map.get(key);
  if (!group) {
    group = { values: [], distM: [], n: 0 };
    map.set(key, group);
  }
  group.values.push(value);
  group.distM.push(distM);
  group.n += 1;
}

function median(values: number[]): number {
  return quantile(values, 0.5);
}

function validSegmentSample(sample: SegmentSample): boolean {
  if (!Number.isFinite(sample.runS) || sample.runS <= 0) return false;
  if (sample.distM <= 0) return false;
  if (sample.flags.includes("run_outlier") || sample.flags.includes("non_positive_run")) return false;
  const upper = Math.max(1800, (sample.distM / 1.0) * 3.6 + 600);
  return sample.runS <= upper;
}

export function buildSegmentStats(samples: SegmentSample[]): SegmentStat[] {
  const bucketGroups = new Map<string, Group>();
  const segmentDayGroups = new Map<string, Group>();
  const lineDayGroups = new Map<string, Group>();
  const companyDayGroups = new Map<string, Group>();
  const globalDayGroups = new Map<string, Group>();

  for (const sample of samples) {
    if (!validSegmentSample(sample)) continue;
    const key = groupKey(sample.company, sample.lineId, sample.direction, sample.fromIdx, sample.dayType, sample.bucket);
    addSample(bucketGroups, key, sample.runS, sample.distM);
    addSample(
      segmentDayGroups,
      groupKey(sample.company, sample.lineId, sample.direction, sample.fromIdx, sample.dayType),
      sample.runS,
      sample.distM,
    );
    addSample(lineDayGroups, groupKey(sample.company, sample.lineId, sample.direction, sample.dayType), sample.runS, sample.distM);
    addSample(companyDayGroups, groupKey(sample.company, sample.dayType), sample.runS, sample.distM);
    addSample(globalDayGroups, groupKey(sample.dayType), sample.runS, sample.distM);
  }

  const linePerKm = new Map<string, { mean: number; sd: number; n: number }>();
  for (const [key, group] of lineDayGroups) {
    const logs: number[] = [];
    for (let i = 0; i < group.values.length; i += 1) {
      const km = group.distM[i]! / 1000;
      if (km >= 0.05) logs.push(Math.log(group.values[i]! / km));
    }
    if (logs.length > 0) {
      const stats = meanSd(logs);
      linePerKm.set(key, { ...stats, n: logs.length });
    }
  }
  const companyPerKm = new Map<string, { mean: number; sd: number; n: number }>();
  for (const [key, group] of companyDayGroups) {
    const logs: number[] = [];
    for (let i = 0; i < group.values.length; i += 1) {
      const km = group.distM[i]! / 1000;
      if (km >= 0.05) logs.push(Math.log(group.values[i]! / km));
    }
    if (logs.length > 0) {
      const stats = meanSd(logs);
      companyPerKm.set(key, { ...stats, n: logs.length });
    }
  }
  const globalPerKm = new Map<string, { mean: number; sd: number; n: number }>();
  for (const [key, group] of globalDayGroups) {
    const logs: number[] = [];
    for (let i = 0; i < group.values.length; i += 1) {
      const km = group.distM[i]! / 1000;
      if (km >= 0.05) logs.push(Math.log(group.values[i]! / km));
    }
    if (logs.length > 0) {
      const stats = meanSd(logs);
      globalPerKm.set(key, { ...stats, n: logs.length });
    }
  }

  const result: SegmentStat[] = [];
  for (const [key, group] of bucketGroups) {
    const [company, lineId, directionText, fromIdxText, dayTypeRaw, bucketText] = key.split("|");
    const dayType = dayTypeRaw as DayType;
    const direction = Number(directionText) as Direction;
    const fromIdx = Number(fromIdxText);
    const bucket = Number(bucketText);
    const distM = median(group.distM);
    const km = Math.max(0.05, distM / 1000);
    const own = meanSd(group.values.map((value) => Math.log(value)));
    const segDay = segmentDayGroups.get(groupKey(company!, lineId!, direction, fromIdx, dayType));
    const line = linePerKm.get(groupKey(company!, lineId!, direction, dayType));
    const companyStats = companyPerKm.get(groupKey(company!, dayType));
    const global = globalPerKm.get(groupKey(dayType));

    let parentMean: number;
    let parentSd: number;
    if (segDay && segDay.values.length >= 3) {
      const stats = meanSd(segDay.values.map((value) => Math.log(value)));
      parentMean = stats.mean;
      parentSd = stats.sd;
    } else if (line) {
      parentMean = line.mean + Math.log(km);
      parentSd = line.sd;
    } else if (companyStats) {
      parentMean = companyStats.mean + Math.log(km);
      parentSd = companyStats.sd;
    } else if (global) {
      parentMean = global.mean + Math.log(km);
      parentSd = global.sd;
    } else {
      parentMean = Math.log(km * 163.6);
      parentSd = 0.45;
    }

    const n = group.values.length;
    const nEff = n + SHRINK_K;
    const meanLog = (n * own.mean + SHRINK_K * parentMean) / nEff;
    const sdLog = Math.sqrt((n * own.sd * own.sd + SHRINK_K * parentSd * parentSd) / nEff);
    result.push({
      company: company as CompanyId,
      lineId: lineId!,
      direction,
      fromIdx,
      dayType,
      bucket,
      n,
      nEff,
      distM,
      p50S: Math.exp(meanLog),
      p85S: Math.exp(meanLog + 1.036 * sdLog),
      p95S: Math.exp(meanLog + 1.645 * sdLog),
      meanLog,
      sdLog,
      source: n >= MIN_OBSERVED_N ? "observed" : "shrunk",
    });
  }
  return result.sort((a, b) =>
    a.company.localeCompare(b.company) ||
    a.lineId.localeCompare(b.lineId) ||
    a.direction - b.direction ||
    a.fromIdx - b.fromIdx ||
    a.dayType.localeCompare(b.dayType) ||
    a.bucket - b.bucket,
  );
}

function validDwellSample(sample: DwellSample): boolean {
  return Number.isFinite(sample.dwellS) && sample.dwellS >= 0 && sample.dwellS <= 1800 && !sample.flags.includes("long_stop");
}

export function buildDwellStats(samples: DwellSample[]): DwellStat[] {
  const bucketGroups = new Map<string, Group>();
  const stationDayGroups = new Map<string, Group>();
  const lineDayGroups = new Map<string, Group>();
  const companyDayGroups = new Map<string, Group>();
  const globalDayGroups = new Map<string, Group>();

  for (const sample of samples) {
    if (!validDwellSample(sample)) continue;
    const value = Math.max(1, sample.dwellS);
    addSample(bucketGroups, groupKey(sample.company, sample.lineId, sample.direction, sample.stationIdx, sample.dayType, sample.bucket), value, 0);
    addSample(stationDayGroups, groupKey(sample.company, sample.lineId, sample.direction, sample.stationIdx, sample.dayType), value, 0);
    addSample(lineDayGroups, groupKey(sample.company, sample.lineId, sample.direction, sample.dayType), value, 0);
    addSample(companyDayGroups, groupKey(sample.company, sample.dayType), value, 0);
    addSample(globalDayGroups, groupKey(sample.dayType), value, 0);
  }

  const statOf = (map: Map<string, Group>, key: string): { mean: number; sd: number; n: number } | undefined => {
    const group = map.get(key);
    if (!group) return undefined;
    const stats = meanSd(group.values.map((value) => Math.log(value)));
    return { ...stats, n: group.values.length };
  };

  const result: DwellStat[] = [];
  for (const [key, group] of bucketGroups) {
    const [company, lineId, directionText, stationIdxText, dayTypeRaw, bucketText] = key.split("|");
    const dayType = dayTypeRaw as DayType;
    const direction = Number(directionText) as Direction;
    const stationIdx = Number(stationIdxText);
    const bucket = Number(bucketText);
    const own = meanSd(group.values.map((value) => Math.log(value)));
    const station = statOf(stationDayGroups, groupKey(company!, lineId!, direction, stationIdx, dayType));
    const line = statOf(lineDayGroups, groupKey(company!, lineId!, direction, dayType));
    const companyStats = statOf(companyDayGroups, groupKey(company!, dayType));
    const global = statOf(globalDayGroups, groupKey(dayType));
    const parent = station && station.n >= 3 ? station : line ?? companyStats ?? global;
    const parentMean = parent?.mean ?? Math.log(20);
    const parentSd = parent?.sd ?? 0.45;
    const n = group.values.length;
    const nEff = n + SHRINK_K;
    const meanLog = (n * own.mean + SHRINK_K * parentMean) / nEff;
    const sdLog = Math.sqrt((n * own.sd * own.sd + SHRINK_K * parentSd * parentSd) / nEff);
    result.push({
      company: company as CompanyId,
      lineId: lineId!,
      direction,
      stationIdx,
      dayType,
      bucket,
      n,
      nEff,
      p50S: Math.exp(meanLog),
      p85S: Math.exp(meanLog + 1.036 * sdLog),
      meanLog,
      sdLog,
      source: n >= MIN_OBSERVED_N ? "observed" : "shrunk",
    });
  }
  return result;
}

export function buildEtaModel(
  geometries: LineGeometry[],
  segmentStats: SegmentStat[],
  dwellStats: DwellStat[],
  generatedAt = new Date().toISOString(),
): EtaModel {
  const segMap = new Map<string, SegmentStat>();
  for (const stat of segmentStats) {
    segMap.set(
      groupKey(stat.company, stat.lineId, stat.direction, stat.fromIdx, stat.dayType, stat.bucket),
      stat,
    );
  }
  const dwellMap = new Map<string, DwellStat>();
  for (const stat of dwellStats) {
    dwellMap.set(
      groupKey(stat.company, stat.lineId, stat.direction, stat.stationIdx, stat.dayType, stat.bucket),
      stat,
    );
  }

  const lineFallback = new Map<string, { perKmS: number; dwellS: number }>();
  const lineAgg = new Map<string, { seconds: number; km: number; dwellSeconds: number; dwellN: number }>();
  for (const stat of segmentStats) {
    const key = geometryKey(stat.company, stat.lineId, stat.direction);
    const agg = lineAgg.get(key) ?? { seconds: 0, km: 0, dwellSeconds: 0, dwellN: 0 };
    agg.seconds += stat.p50S * stat.n;
    agg.km += (stat.distM / 1000) * stat.n;
    lineAgg.set(key, agg);
  }
  for (const stat of dwellStats) {
    const key = geometryKey(stat.company, stat.lineId, stat.direction);
    const agg = lineAgg.get(key) ?? { seconds: 0, km: 0, dwellSeconds: 0, dwellN: 0 };
    agg.dwellSeconds += stat.p50S * stat.n;
    agg.dwellN += stat.n;
    lineAgg.set(key, agg);
  }
  for (const [key, agg] of lineAgg) {
    lineFallback.set(key, {
      perKmS: agg.km > 0 ? agg.seconds / agg.km : 163.6,
      dwellS: agg.dwellN > 0 ? agg.dwellSeconds / agg.dwellN : 20,
    });
  }

  const lines: Record<string, EtaLineModel> = {};
  for (const geometry of geometries) {
    if (!geometry.usable) continue;
    const key = geometryKey(geometry.company, geometry.lineId, geometry.direction);
    const fallback = lineFallback.get(key) ?? { perKmS: 163.6, dwellS: 20 };
    const segments: ModelSegment[] = [];
    for (const segment of geometry.segments) {
      const stats: ModelSegment["stats"] = { weekday: {}, weekend: {}, holiday: {} };
      for (const dayType of DAY_TYPES) {
        for (let bucket = 0; bucket < 48; bucket += 1) {
          const stat = segMap.get(groupKey(geometry.company, geometry.lineId, geometry.direction, segment.fromIdx, dayType, bucket));
          if (!stat || stat.n <= 0) continue;
          stats[dayType][bucket] = [
            Math.round(stat.p50S * 10) / 10,
            Math.round(stat.p85S * 10) / 10,
            Math.round(stat.sdLog * 1000) / 1000,
            stat.n,
          ];
        }
      }
      segments.push({ fromIdx: segment.fromIdx, toIdx: segment.toIdx, distM: Math.round(segment.distM * 10) / 10, stats });
    }

    const dwell: ModelDwell[] = [];
    for (const station of geometry.stations) {
      const stats: ModelDwell["stats"] = { weekday: {}, weekend: {}, holiday: {} };
      for (const dayType of DAY_TYPES) {
        for (let bucket = 0; bucket < 48; bucket += 1) {
          const stat = dwellMap.get(groupKey(geometry.company, geometry.lineId, geometry.direction, station.index, dayType, bucket));
          if (!stat || stat.n <= 0) continue;
          stats[dayType][bucket] = [Math.round(stat.p50S * 10) / 10, Math.round(stat.sdLog * 1000) / 1000, stat.n];
        }
      }
      dwell.push({ stationIdx: station.index, stats });
    }

    lines[key] = {
      company: geometry.company,
      lineId: geometry.lineId,
      direction: geometry.direction,
      name: geometry.name,
      totalM: Math.round(geometry.totalM * 10) / 10,
      stationIdx: geometry.stations.map((station) => station.index),
      stationProgress: geometry.stations.map((station) => Math.round(station.progressM * 10) / 10),
      stationNames: geometry.stations.map((station) => station.name),
      segments,
      dwell,
      fallbackPerKmS: Math.round(fallback.perKmS * 10) / 10,
      fallbackDwellS: Math.round(fallback.dwellS * 10) / 10,
      flags: geometry.flags,
    };
  }

  return { generatedAt, lines };
}

export function statBucketLabel(stat: { bucket: number }): string {
  return bucketLabel(stat.bucket);
}

export { dayTypeOf };
