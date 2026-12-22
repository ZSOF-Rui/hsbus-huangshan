/**
 * 行程重建：路线约束的一维 HMM 平滑 + 过站/停站检测 + 调车标记。
 *
 * 输入是采集器落库的观测；输出是行程、过站时刻与段样本。
 * 不依赖任何第三方库，可在 Node 与测试里直接跑。
 */
import type { CompanyId, GeoPoint } from "../types.ts";
import {
  angleDiff,
  bearingAtProgress,
  bearingDegrees,
  distanceMeters,
  projectOnLine,
  stationArrayIndex,
} from "./geometry.ts";
import type { GeoStation, LineGeometry } from "./geometry.ts";
import type {
  MatchedObservation,
  ObservationInput,
  ReconstructedTrip,
  SmoothedFrame,
  TripSegmentPass,
  TripStationTime,
} from "./types.ts";

export interface MatchOptions {
  /** 离走向多远算离线（米）；默认按公司城区/县乡区分 */
  offRouteM?: number;
  maxSpeedKmh?: number;
}

export interface ReconstructOptions extends MatchOptions {
  /** 超过这个间隔就断开行程（毫秒） */
  maxGapMs?: number;
  /** HMM 平滑；关闭后直接使用投影进度（排障用） */
  hmm?: boolean;
  /** 最短有效行程站数 */
  minStations?: number;
  /** 判为调车的离线距离（米）；默认县乡为离线阈值的 2 倍且不低于 1.2km */
  deadheadOffRouteM?: number;
}

const DEFAULT_MAX_GAP_MS = 300_000;
const DEFAULT_MAX_SPEED_KMH = 90;
const MIN_MOVING_SPEED_KMH = 1.5;

function defaultOffRoute(company: CompanyId): number {
  // 乡镇/山区线路（歙县 04、休宁 08、祁门 07）的道路走向与站点连线偏差大，
  // 城区（01/02）保持 300m，避免把邻线车辆算进来。
  if (company === "04") return 800;
  if (company === "08") return 700;
  if (company === "07") return 500;
  return 300;
}

function defaultDeadheadOffRoute(company: CompanyId, offRouteM: number): number {
  // 县乡线路的离线阈值内仍可能是几何偏差；调车/串线需要整段明显远离走向才算。
  if (company === "04" || company === "07" || company === "08") {
    return Math.max(offRouteM * 2, 1200);
  }
  return offRouteM;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/** 投影 + 差分速度 + 方向/跳变标记。 */
export function matchObservations(
  observations: ObservationInput[],
  geometry: LineGeometry,
  options: MatchOptions = {},
): MatchedObservation[] {
  const offRouteM = options.offRouteM ?? defaultOffRoute(geometry.company);
  const maxSpeedKmh = options.maxSpeedKmh ?? DEFAULT_MAX_SPEED_KMH;
  const sorted = [...observations].sort((a, b) => a.ts - b.ts);
  const result: MatchedObservation[] = [];
  let previous: MatchedObservation | null = null;

  for (const observation of sorted) {
    const flags = new Set(observation.flags ?? []);
    let matchDistM: number | null = null;
    let progressM: number | null = null;
    let bearing = observation.bearing;

    if (!geometry.usable) {
      flags.add("no_geometry");
    } else {
      const projection = projectOnLine(geometry, observation.point);
      if (projection) {
        matchDistM = projection.distM;
        progressM = projection.progressM;
      }
    }

    if (matchDistM !== null && matchDistM > offRouteM) {
      flags.add("off_route");
    }

    const matched: MatchedObservation = {
      ...observation,
      matchDistM,
      progressM,
      offRoute: matchDistM === null || matchDistM > offRouteM,
      flags: [...flags],
      ...(bearing !== undefined ? { bearing } : {}),
    };

    if (previous && previous.progressM !== null && progressM !== null) {
      const dt = (observation.ts - previous.ts) / 1000;
      if (dt > 3) {
        const dist = distanceMeters(previous.point, observation.point);
        const speed = (dist / dt) * 3.6;
        matched.measuredSpeed = speed;
        if (speed > 130 && dist > 500) {
          matched.flags.push("jump");
          matched.offRoute = true;
        }
        if (bearing === undefined && dist > 20) {
          bearing = bearingDegrees(previous.point, observation.point);
          matched.bearing = bearing;
        }
        if (speed > maxSpeedKmh * 1.5 && dist > 1000) {
          matched.flags.push("speed_outlier");
        }
      }
    } else if (previous && progressM !== null) {
      const dt = (observation.ts - previous.ts) / 1000;
      if (dt > 3) {
        const dist = distanceMeters(previous.point, observation.point);
        matched.measuredSpeed = (dist / dt) * 3.6;
      }
    }

    result.push(matched);
    if (progressM !== null && !matched.flags.includes("jump")) previous = matched;
  }
  return result;
}

interface SplitChunk {
  observations: MatchedObservation[];
}

function splitByVehicle(
  observations: MatchedObservation[],
  geometry: LineGeometry,
  maxGapMs: number,
  deadheadM: number,
): SplitChunk[] {
  const chunks: SplitChunk[] = [];
  let current: MatchedObservation[] = [];
  let offRouteRun = 0;
  let offRouteStart = 0;

  const flush = () => {
    if (current.length > 0) chunks.push({ observations: current });
    current = [];
  };

  for (const observation of observations) {
    const prev = current[current.length - 1];
    if (prev) {
      const gap = observation.ts - prev.ts;
      const prevProgress = prev.progressM;
      const progress = observation.progressM;
      if (gap > maxGapMs) {
        flush();
        offRouteRun = 0;
      } else if (prev.direction !== observation.direction) {
        flush();
        offRouteRun = 0;
      } else if (
        prevProgress !== null &&
        progress !== null &&
        prevProgress > geometry.totalM * 0.2 &&
        progress < prevProgress - Math.max(800, geometry.totalM * 0.15)
      ) {
        // 回到起点/掉头：新行程
        flush();
        offRouteRun = 0;
      }
    }
    current.push(observation);
    const farOff = observation.matchDistM === null || observation.matchDistM > deadheadM;
    if (farOff) {
      if (offRouteRun === 0) offRouteStart = observation.ts;
      offRouteRun += 1;
      if (offRouteRun >= 4 && observation.ts - offRouteStart > 8 * 60_000) {
        flush();
        offRouteRun = 0;
      }
    } else {
      offRouteRun = 0;
    }
  }
  flush();
  return chunks;
}

function emissionCost(
  frame: MatchedObservation,
  binM: number,
  geometry: LineGeometry,
  binBearing: number,
): number {
  let cost = 0;
  if (frame.progressM !== null) {
    const sigma = geometry.company === "04" || geometry.company === "07" ? 28 : 20;
    const diff = (binM - frame.progressM) / sigma;
    cost += Math.min(12, 0.5 * diff * diff);
  }

  const speed = frame.speedSrc ?? frame.measuredSpeed ?? 0;
  if (frame.bearing !== undefined && speed > 12) {
    const diff = angleDiff(frame.bearing, binBearing);
    cost += 2.5 * (1 - Math.cos((diff * Math.PI) / 180));
    if (diff > 120) cost += 3;
  }

  if (frame.stopIndexSrc !== undefined) {
    const index = stationArrayIndex(geometry, frame.stopIndexSrc);
    if (index >= 0) {
      const stationProgress = geometry.stations[index]!.progressM;
      const diff = Math.abs(binM - stationProgress) / 450;
      cost += Math.min(4, 0.8 * diff * diff);
    }
  }
  return cost;
}

function transitionCost(
  deltaM: number,
  expectedM: number,
  sigmaM: number,
  maxDistM: number,
): number {
  let cost = 0.5 * Math.pow((deltaM - expectedM) / sigmaM, 2);
  if (cost > 9) cost = 9;
  // 60 秒采样 + 投影翻转时会出现超速/倒退步；用软惩罚代替无穷大，
  // 否则整条 Viterbi 链会因单帧不可达而崩溃（全部进度归零）。
  if (deltaM > maxDistM) cost += 10 + (deltaM - maxDistM) / 50;
  if (deltaM < -10) cost += 2 + Math.abs(deltaM) / 100;
  return cost;
}

function hmmSmooth(
  frames: MatchedObservation[],
  geometry: LineGeometry,
  maxSpeedKmh: number,
): SmoothedFrame[] {
  const count = frames.length;
  if (count === 0) return [];
  if (count === 1) {
    const only = frames[0]!;
    return [{ ts: only.ts, progressM: only.progressM ?? 0, matchDistM: only.matchDistM, flags: [...only.flags] }];
  }

  let binSize = Math.max(20, Math.min(30, geometry.totalM / 800));
  let bins = Math.floor(geometry.totalM / binSize) + 1;
  if (bins * count > 6_000_000) {
    binSize = Math.ceil(geometry.totalM / Math.max(200, 6_000_000 / count));
    bins = Math.floor(geometry.totalM / binSize) + 1;
  }
  const binBearing = new Float64Array(bins);
  for (let i = 0; i < bins; i += 1) {
    binBearing[i] = bearingAtProgress(geometry, i * binSize) ?? 0;
  }

  const speeds: number[] = [];
  for (let i = 1; i < count; i += 1) {
    const a = frames[i - 1]!;
    const b = frames[i]!;
    const dt = (b.ts - a.ts) / 1000;
    if (dt <= 0 || dt > 300 || a.progressM === null || b.progressM === null) continue;
    const speed = ((b.progressM - a.progressM) / dt) * 3.6;
    if (speed >= 3 && speed <= 90) speeds.push(speed);
  }
  const medianSpeedKmh = speeds.length > 0 ? median(speeds) : 22;

  // Viterbi 只在投影点附近的开窗内搜：GPS 投影已经把候选压到很小，
  // 全程扫 bins（几十公里线路 >1000 格）会让每天几十万帧的重建慢一个数量级。
  const halfWindow = Math.ceil((geometry.company === "04" || geometry.company === "07" ? 600 : 400) / binSize);
  const lowBin = new Int32Array(count);
  const highBin = new Int32Array(count);
  for (let t = 0; t < count; t += 1) {
    const center = Math.round((frames[t]!.progressM ?? 0) / binSize);
    lowBin[t] = Math.max(0, center - halfWindow);
    highBin[t] = Math.min(bins - 1, center + halfWindow);
  }

  const parents = new Int32Array(count * bins);
  let prevCost = new Float64Array(bins);
  let currCost = new Float64Array(bins);
  prevCost.fill(Infinity);
  const first = frames[0]!;
  for (let j = lowBin[0]!; j <= highBin[0]!; j += 1) {
    prevCost[j] = emissionCost(first, j * binSize, geometry, binBearing[j]!);
    parents[j] = -1;
  }

  const maxSpeedMs = (maxSpeedKmh * 1000) / 3600;
  for (let t = 1; t < count; t += 1) {
    const frame = frames[t]!;
    const previous = frames[t - 1]!;
    const dt = Math.max(1, (frame.ts - previous.ts) / 1000);
    const maxDist = maxSpeedMs * dt + 120;
    const speedKmh = frame.speedSrc ?? frame.measuredSpeed ?? (frame.progressM !== null && previous.progressM !== null
      ? Math.max(0, ((frame.progressM - previous.progressM) / dt) * 3.6)
      : medianSpeedKmh);
    const nearStation =
      frame.progressM !== null &&
      geometry.stations.some((station) => Math.abs(station.progressM - frame.progressM!) <= 70);
    let expectedDist: number;
    if (speedKmh >= 2) expectedDist = (speedKmh * 1000 * dt) / 3600;
    else if (nearStation && speedKmh < 1) expectedDist = 0;
    else expectedDist = (medianSpeedKmh * 1000 * dt) / 3600;
    const sigma = Math.max(binSize * 2, expectedDist * 0.55, 120);

    currCost.fill(Infinity);
    const base = t * bins;
    const prevLow = lowBin[t - 1]!;
    const prevHigh = highBin[t - 1]!;
    for (let j = lowBin[t]!; j <= highBin[t]!; j += 1) {
      const emission = emissionCost(frame, j * binSize, geometry, binBearing[j]!);
      let best = Infinity;
      let bestPrev = -1;
      for (let k = prevLow; k <= prevHigh; k += 1) {
        const prevValue = prevCost[k]!;
        if (prevValue === Infinity) continue;
        const delta = (j - k) * binSize;
        const cost = prevValue + transitionCost(delta, expectedDist, sigma, maxDist);
        if (cost < best) {
          best = cost;
          bestPrev = k;
        }
      }
      currCost[j] = best + emission;
      parents[base + j] = bestPrev;
    }
    const swap = prevCost;
    prevCost = currCost;
    currCost = swap;
  }

  let bestBin = lowBin[count - 1]!;
  let bestCost = Infinity;
  for (let j = lowBin[count - 1]!; j <= highBin[count - 1]!; j += 1) {
    if (prevCost[j]! < bestCost) {
      bestCost = prevCost[j]!;
      bestBin = j;
    }
  }
  const path = new Array<number>(count);
  let bin = bestBin;
  for (let t = count - 1; t >= 0; t -= 1) {
    path[t] = bin;
    const parent = parents[t * bins + bin]!;
    if (parent >= 0) bin = parent;
  }
  for (let t = 1; t < count; t += 1) {
    if (path[t] === undefined) path[t] = path[t - 1] ?? 0;
  }
  const smoothed: SmoothedFrame[] = [];
  let last = path[0] ?? 0;
  for (let t = 0; t < count; t += 1) {
    const rawBin = path[t] ?? last;
    const monotonic = Math.max(last, rawBin);
    last = monotonic;
    const frame = frames[t]!;
    smoothed.push({
      ts: frame.ts,
      progressM: Math.max(0, Math.min(geometry.totalM, monotonic * binSize)),
      matchDistM: frame.matchDistM,
      flags: [...frame.flags],
    });
  }

  // 分箱量化会让末帧比真实投影少最多一个 bin，导致终点站永远“未到达”；
  // 末帧投影已到终点附近时，用原始投影补上这一小段。
  const lastFrame = frames[count - 1]!;
  const lastStation = geometry.stations[geometry.stations.length - 1];
  if (
    lastFrame.progressM !== null &&
    lastStation &&
    lastFrame.progressM >= lastStation.progressM - 60 &&
    smoothed[count - 1]!.progressM < lastFrame.progressM
  ) {
    smoothed[count - 1]!.progressM = Math.min(geometry.totalM, lastFrame.progressM);
  }
  return smoothed;
}

function isLowSpeed(frames: SmoothedFrame[], index: number): boolean {
  const frame = frames[index]!;
  const previous = frames[index - 1];
  const next = frames[index + 1];
  if (previous) {
    const dt = (frame.ts - previous.ts) / 1000;
    if (dt > 10 && Math.abs(frame.progressM - previous.progressM) / dt < 1.2) return true;
  }
  if (next) {
    const dt = (next.ts - frame.ts) / 1000;
    if (dt > 10 && Math.abs(next.progressM - frame.progressM) / dt < 1.2) return true;
  }
  return false;
}

function detectStationTimes(frames: SmoothedFrame[], geometry: LineGeometry): TripStationTime[] {
  const result: TripStationTime[] = [];
  const startTs = frames[0]?.ts ?? 0;
  const startProgress = frames[0]?.progressM ?? 0;
  const stopRadius = 45;

  for (let s = 0; s < geometry.stations.length; s += 1) {
    const station: GeoStation = geometry.stations[s]!;
    const flags: string[] = [];
    let arrivedAt: number | null = null;
    let departedAt: number | null = null;

    // 行程从半路开始：起点之前的站没有经过观测，不能按首帧时间记“已过站”，
    // 否则会生成一批 0 秒段，污染训练与回测。
    if (station.progressM < startProgress - stopRadius) {
      flags.push("before_start");
      result.push({
        index: station.index,
        arrivedAt: null,
        departedAt: null,
        arrivalS: null,
        departureS: null,
        flags,
      });
      continue;
    }

    let crossing = -1;
    for (let i = 0; i < frames.length; i += 1) {
      if (frames[i]!.progressM >= station.progressM - 0.5) {
        crossing = i;
        break;
      }
    }

    if (crossing < 0) {
      flags.push("not_reached");
      result.push({
        index: station.index,
        arrivedAt: null,
        departedAt: null,
        arrivalS: null,
        departureS: null,
        flags,
      });
      continue;
    }

    let crossingTs = frames[crossing]!.ts;
    if (crossing > 0) {
      const prev = frames[crossing - 1]!;
      const curr = frames[crossing]!;
      const span = curr.progressM - prev.progressM;
      if (span > 1) {
        const ratio = Math.max(0, Math.min(1, (station.progressM - prev.progressM) / span));
        crossingTs = prev.ts + ratio * (curr.ts - prev.ts);
        flags.push("time_interpolated");
      }
    }

    // 站点附近的低速帧构成停站；只有跨过两个采样点才算“停站”，否则记为通过。
    let firstNear = -1;
    let lastNear = -1;
    let lowCount = 0;
    const windowStart = Math.max(0, crossing - 4);
    const windowEnd = Math.min(frames.length - 1, crossing + 4);
    for (let i = windowStart; i <= windowEnd; i += 1) {
      if (Math.abs(frames[i]!.progressM - station.progressM) > stopRadius) continue;
      if (firstNear < 0) firstNear = i;
      lastNear = i;
      if (isLowSpeed(frames, i)) lowCount += 1;
    }

    if (firstNear >= 0 && lastNear > firstNear && lowCount >= 2) {
      arrivedAt = frames[firstNear]!.ts;
      departedAt = frames[lastNear]!.ts;
      flags.push("dwell");
    } else {
      arrivedAt = crossingTs;
      departedAt = crossingTs;
      flags.push("pass_through");
    }

    if (s === 0 && frames[0] && Math.abs(frames[0].progressM - station.progressM) <= stopRadius) {
      arrivedAt = frames[0].ts;
      if (departedAt !== null && departedAt < arrivedAt) departedAt = arrivedAt;
    }
    if (s === geometry.stations.length - 1) {
      departedAt = null;
    }
    if (arrivedAt !== null && departedAt !== null && departedAt - arrivedAt > 20 * 60_000) {
      flags.push("long_stop");
    }

    result.push({
      index: station.index,
      arrivedAt,
      departedAt,
      arrivalS: arrivedAt === null ? null : Math.round((arrivedAt - startTs) / 1000),
      departureS: departedAt === null ? null : Math.round((departedAt - startTs) / 1000),
      flags,
    });
  }

  // 过站时刻必须单调；插值误差导致的小幅倒序只记录，不强行改真实观测。
  for (let i = 1; i < result.length; i += 1) {
    const prev = result[i - 1]!;
    const curr = result[i]!;
    const prevTime = prev.departedAt ?? prev.arrivedAt;
    const currTime = curr.arrivedAt;
    if (prevTime !== null && currTime !== null && currTime < prevTime - 30_000) {
      curr.flags.push("time_regression");
    }
  }
  return result;
}

function buildSegments(
  stationTimes: TripStationTime[],
  geometry: LineGeometry,
  startTs: number,
): TripSegmentPass[] {
  const segments: TripSegmentPass[] = [];
  const byIndex = new Map(geometry.stations.map((station, index) => [station.index, index]));
  for (const segment of geometry.segments) {
    const fromPos = byIndex.get(segment.fromIdx);
    const toPos = byIndex.get(segment.toIdx);
    if (fromPos === undefined || toPos === undefined) continue;
    const from = stationTimes[fromPos];
    const to = stationTimes[toPos];
    if (!from || !to) continue;
    const departedAt = from.departedAt;
    const arrivedAt = to.arrivedAt;
    if (departedAt === null || arrivedAt === null) continue;
    const runS = (arrivedAt - departedAt) / 1000;
    const flags: string[] = [];
    if (runS <= 0) flags.push("non_positive_run");
    const upper = Math.max(1800, (segment.distM / 1.0) * 3.6 + 600);
    if (runS > upper) flags.push("run_outlier");
    if (segment.distM < 30) flags.push("short_segment");
    const dwellBeforeS =
      from.arrivedAt !== null ? Math.max(0, (departedAt - from.arrivedAt) / 1000) : 0;
    segments.push({
      fromIdx: segment.fromIdx,
      toIdx: segment.toIdx,
      departedAt,
      arrivedAt,
      runS,
      dwellBeforeS,
      distM: segment.distM,
      flags,
    });
  }
  return segments;
}

function reconstructVehicle(
  observations: MatchedObservation[],
  geometry: LineGeometry,
  options: ReconstructOptions,
): ReconstructedTrip[] {
  const maxGapMs = options.maxGapMs ?? DEFAULT_MAX_GAP_MS;
  const offRouteM = options.offRouteM ?? defaultOffRoute(geometry.company);
  const deadheadM = options.deadheadOffRouteM ?? defaultDeadheadOffRoute(geometry.company, offRouteM);
  const chunks = splitByVehicle(observations, geometry, maxGapMs, deadheadM);
  const trips: ReconstructedTrip[] = [];

  for (const chunk of chunks) {
    const usable = chunk.observations.filter(
      (observation) => observation.progressM !== null && !observation.flags.includes("jump"),
    );
    if (usable.length < 3) continue;

    const smoothed =
      options.hmm === false
        ? usable.map<SmoothedFrame>((observation) => ({
            ts: observation.ts,
            progressM: observation.progressM!,
            matchDistM: observation.matchDistM,
            flags: [...observation.flags],
          }))
        : hmmSmooth(usable, geometry, options.maxSpeedKmh ?? DEFAULT_MAX_SPEED_KMH);

    if (smoothed.length < 3) continue;
    const stationTimes = detectStationTimes(smoothed, geometry);
    const segments = buildSegments(stationTimes, geometry, smoothed[0]!.ts);
    const reached = stationTimes.filter((station) => station.arrivedAt !== null);
    const progressSpan = smoothed[smoothed.length - 1]!.progressM - smoothed[0]!.progressM;
    const offRouteCount = chunk.observations.filter(
      (observation) => observation.matchDistM === null || observation.matchDistM > deadheadM,
    ).length;
    const offRouteRatio = offRouteCount / Math.max(1, chunk.observations.length);
    const flags: string[] = [];
    if (offRouteRatio > 0.3) flags.push("off_route_ratio");
    if (chunk.observations.some((observation) => observation.flags.includes("src_not_travel"))) {
      flags.push("src_not_travel");
    }

    let status: ReconstructedTrip["status"];
    if (offRouteRatio > 0.3 || (reached.length < 2 && progressSpan > 1000)) {
      status = "deadhead";
    } else if (
      reached.length >= (options.minStations ?? 3) &&
      progressSpan >= Math.max(500, geometry.totalM * 0.15)
    ) {
      const firstReached = reached[0]!;
      const lastReached = reached[reached.length - 1]!;
      status =
        firstReached.index === geometry.stations[0]!.index &&
        lastReached.index === geometry.stations[geometry.stations.length - 1]!.index &&
        progressSpan >= geometry.totalM * 0.75
          ? "complete"
          : "partial";
    } else {
      status = "short";
    }

    if (status === "deadhead") flags.push("excluded_from_stats");
    trips.push({
      company: geometry.company,
      lineId: geometry.lineId,
      direction: geometry.direction,
      vehicleKey: chunk.observations[0]!.vehicleKey,
      ...(chunk.observations[0]!.plate ? { plate: chunk.observations[0]!.plate } : {}),
      geometry,
      startedAt: smoothed[0]!.ts,
      endedAt: smoothed[smoothed.length - 1]!.ts,
      status,
      flags,
      obsCount: chunk.observations.length,
      frames: smoothed,
      stationTimes,
      segments,
    });
  }
  return trips;
}

/** 把一辆或多辆车的观测重建成行程。 */
export function reconstructTrips(
  observations: ObservationInput[],
  geometry: LineGeometry,
  options: ReconstructOptions = {},
): ReconstructedTrip[] {
  if (!geometry.usable) return [];
  const matched = matchObservations(observations, geometry, options);
  const byVehicle = new Map<string, MatchedObservation[]>();
  for (const observation of matched) {
    const list = byVehicle.get(observation.vehicleKey);
    if (list) list.push(observation);
    else byVehicle.set(observation.vehicleKey, [observation]);
  }
  const trips: ReconstructedTrip[] = [];
  for (const list of byVehicle.values()) {
    trips.push(...reconstructVehicle(list, geometry, options));
  }
  return trips.sort((a, b) => a.startedAt - b.startedAt);
}

/** 供采集器使用的轻量匹配：只要进度和标记，不做 HMM。 */
export function matchObservation(
  observation: ObservationInput,
  geometry: LineGeometry,
  previous?: MatchedObservation | null,
  options: MatchOptions = {},
): MatchedObservation {
  const list = matchObservations(previous ? [previous, observation] : [observation], geometry, options);
  return list[list.length - 1]!;
}

export { MIN_MOVING_SPEED_KMH };
