/** 线路几何：把 GCJ-02 站点与走向折线变成可计算的一维里程坐标。 */
import type { CompanyId, Direction, GeoPoint } from "../types.ts";

export interface GeometryStationInput {
  name: string;
  seq: number;
  point: GeoPoint;
  noCoord?: boolean;
}

export interface GeoStation {
  /** 1 起始的站序（与源站对外站序一致） */
  index: number;
  name: string;
  point: GeoPoint | null;
  /** 沿线路的累计弧长（米） */
  progressM: number;
  /** projected=站点坐标投影到走向；interpolated=缺坐标按站序插值；uniform=整条线均分 */
  geom: "projected" | "interpolated" | "uniform";
  /** 投影点到走向的距离（米），仅 projected 有意义 */
  matchDistM?: number;
}

export interface GeoSegment {
  fromIdx: number;
  toIdx: number;
  distM: number;
}

export interface LineGeometry {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  name: string;
  totalM: number;
  points: GeoPoint[];
  /** 与 points 对应的局部平面坐标（米） */
  xy: Array<{ x: number; y: number }>;
  cum: number[];
  stations: GeoStation[];
  segments: GeoSegment[];
  flags: string[];
  usable: boolean;
}

export interface Projection {
  progressM: number;
  distM: number;
  segmentIndex: number;
  bearing: number;
  /** 投影点（走向上最近点） */
  point: GeoPoint;
}

const EARTH_LNG_M = 111_320;
const EARTH_LAT_M = 110_574;

export function isGeoPoint(point: GeoPoint | null | undefined): point is GeoPoint {
  return (
    point !== null &&
    point !== undefined &&
    Number.isFinite(point.lng) &&
    Number.isFinite(point.lat) &&
    point.lng > 0 &&
    point.lat > 0
  );
}

/** 局部等距投影（黄山市范围内误差 < 0.2%），够算站距与进度。 */
function toLocal(point: GeoPoint, origin: GeoPoint): { x: number; y: number } {
  const latRad = (origin.lat * Math.PI) / 180;
  return {
    x: (point.lng - origin.lng) * EARTH_LNG_M * Math.cos(latRad),
    y: (point.lat - origin.lat) * EARTH_LAT_M,
  };
}

function fromLocal(x: number, y: number, origin: GeoPoint): GeoPoint {
  const latRad = (origin.lat * Math.PI) / 180;
  return {
    lng: origin.lng + x / (EARTH_LNG_M * Math.cos(latRad)),
    lat: origin.lat + y / EARTH_LAT_M,
  };
}

export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const p = toLocal(a, b);
  return Math.hypot(p.x, p.y);
}

/** 方位角：正北 0°，顺时针 0-360。 */
export function bearingDegrees(a: GeoPoint, b: GeoPoint): number {
  const latRad = (a.lat * Math.PI) / 180;
  const dx = (b.lng - a.lng) * EARTH_LNG_M * Math.cos(latRad);
  const dy = (b.lat - a.lat) * EARTH_LAT_M;
  const deg = (Math.atan2(dx, dy) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** 两个方位角的最小夹角（0-180°）。 */
export function angleDiff(a: number, b: number): number {
  const diff = Math.abs(((a - b) % 360 + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

function dedupePoints(points: GeoPoint[]): GeoPoint[] {
  const result: GeoPoint[] = [];
  for (const point of points) {
    if (!isGeoPoint(point)) continue;
    const last = result[result.length - 1];
    if (last && distanceMeters(last, point) < 1) continue;
    result.push({ lng: point.lng, lat: point.lat });
  }
  return result;
}

function buildLocalFrame(points: GeoPoint[]): { xy: Array<{ x: number; y: number }>; cum: number[] } {
  const origin = points[0]!;
  const xy = points.map((point) => toLocal(point, origin));
  const cum = [0];
  for (let i = 1; i < xy.length; i += 1) {
    const prev = xy[i - 1]!;
    const curr = xy[i]!;
    cum.push(cum[i - 1]! + Math.hypot(curr.x - prev.x, curr.y - prev.y));
  }
  return { xy, cum };
}

function projectOnPolyline(
  points: GeoPoint[],
  xy: Array<{ x: number; y: number }>,
  cum: number[],
  point: GeoPoint,
  startSegment = 0,
): Projection | null {
  if (points.length < 2) return null;
  const origin = points[0]!;
  const target = toLocal(point, origin);
  let best: Projection | null = null;
  let bestDist = Infinity;
  for (let i = Math.max(0, startSegment); i < points.length - 1; i += 1) {
    const a = xy[i]!;
    const b = xy[i + 1]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    if (len2 < 0.01) continue;
    const t = Math.max(0, Math.min(1, ((target.x - a.x) * vx + (target.y - a.y) * vy) / len2));
    const px = a.x + vx * t;
    const py = a.y + vy * t;
    const dist = Math.hypot(target.x - px, target.y - py);
    if (dist < bestDist) {
      bestDist = dist;
      const segLen = Math.sqrt(len2);
      const progress = cum[i]! + segLen * t;
      const pa = points[i]!;
      const pb = points[i + 1]!;
      best = {
        progressM: progress,
        distM: dist,
        segmentIndex: i,
        bearing: bearingDegrees(pa, pb),
        point: fromLocal(px, py, origin),
      };
    }
  }
  return best;
}

function fillInterpolated(
  stations: Array<{ index: number; name: string; point: GeoPoint | null; progressM: number | null; matchDistM?: number }>,
  totalM: number,
): GeoStation[] {
  const result: GeoStation[] = stations.map((station) => ({
    index: station.index,
    name: station.name,
    point: station.point,
    progressM: station.progressM ?? 0,
    geom: station.progressM === null ? "interpolated" : "projected",
    ...(station.matchDistM !== undefined ? { matchDistM: station.matchDistM } : {}),
  }));
  const anchors = result.filter((station) => station.geom === "projected");
  const n = result.length;
  if (n === 0) return result;

  if (anchors.length === 0) {
    for (let i = 0; i < n; i += 1) {
      result[i]!.progressM = n === 1 ? 0 : (totalM * i) / (n - 1);
      result[i]!.geom = "uniform";
    }
    return result;
  }

  const firstAnchor = anchors[0]!;
  const firstIdx = result.indexOf(firstAnchor);
  for (let i = 0; i < firstIdx; i += 1) {
    result[i]!.progressM = firstAnchor.progressM * (i / Math.max(1, firstIdx));
    result[i]!.geom = "interpolated";
  }
  for (let a = 0; a < anchors.length - 1; a += 1) {
    const left = anchors[a]!;
    const right = anchors[a + 1]!;
    const li = result.indexOf(left);
    const ri = result.indexOf(right);
    if (ri - li <= 1) continue;
    const span = right.progressM - left.progressM;
    for (let i = li + 1; i < ri; i += 1) {
      result[i]!.progressM = left.progressM + span * ((i - li) / (ri - li));
      result[i]!.geom = "interpolated";
    }
  }
  const lastAnchor = anchors[anchors.length - 1]!;
  const lastIdx = result.indexOf(lastAnchor);
  for (let i = lastIdx + 1; i < n; i += 1) {
    result[i]!.progressM = lastAnchor.progressM + (totalM - lastAnchor.progressM) * ((i - lastIdx) / (n - lastIdx));
    result[i]!.geom = "interpolated";
  }
  return result;
}

export interface BuildGeometryInput {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  name: string;
  stations: GeometryStationInput[];
  polyline: GeoPoint[];
}

/**
 * 建站序里程。走向优先用源站/离线生成的折线；没有折线时用站点坐标连线，
 * 站点坐标缺失或离走向过远时按站序插值并标记，绝不改展示坐标。
 */
export function buildLineGeometry(input: BuildGeometryInput): LineGeometry {
  const flags: string[] = [];
  const stations = [...input.stations].sort((a, b) => a.seq - b.seq);
  const located = stations.filter((station) => !station.noCoord && isGeoPoint(station.point));

  let points = dedupePoints(input.polyline);
  if (points.length < 2) {
    const stationPoints = dedupePoints(located.map((station) => station.point));
    if (stationPoints.length >= 2) {
      points = stationPoints;
      flags.push("geometry=station_haversine");
    } else {
      flags.push("geometry=none");
      return {
        company: input.company,
        lineId: input.lineId,
        direction: input.direction,
        name: input.name,
        totalM: 0,
        points,
        xy: [],
        cum: [],
        stations: [],
        segments: [],
        flags,
        usable: false,
      };
    }
  } else {
    flags.push("geometry=polyline");
  }

  const { xy, cum } = buildLocalFrame(points);
  const totalM = cum[cum.length - 1] ?? 0;
  if (totalM < 50 || stations.length < 2) {
    flags.push("geometry=too_short");
    return {
      company: input.company,
      lineId: input.lineId,
      direction: input.direction,
      name: input.name,
      totalM,
      points,
      xy,
      cum,
      stations: [],
      segments: [],
      flags,
      usable: false,
    };
  }

  if (stations.length < 2) flags.push("stations<2");

  const offLineLimit = input.company === "04" || input.company === "07" ? 450 : 300;
  const provisional = stations.map((station) => {
    const base = {
      index: station.seq,
      name: station.name,
      point: isGeoPoint(station.point) && !station.noCoord ? station.point : null,
      projectPoint: null as GeoPoint | null,
      progressM: null as number | null,
      matchDistM: undefined as number | undefined,
    };
    if (!base.point) return base;
    const projection = projectOnPolyline(points, xy, cum, base.point);
    if (!projection) return base;
    if (projection.distM > offLineLimit) {
      flags.push("station_off_line");
      return { ...base, matchDistM: projection.distM };
    }
    return { ...base, projectPoint: base.point, progressM: projection.progressM, matchDistM: projection.distM };
  });

  // 站点顺序必须与里程单调一致；站点坐标有偏差时把当前站推到前一站之后并标记。
  let previous = -Infinity;
  let previousSegment = 0;
  let monotonicFixes = 0;
  for (const station of provisional) {
    if (station.projectPoint) {
      const projection = projectOnPolyline(points, xy, cum, station.projectPoint, previousSegment);
      if (projection) {
        let progress = projection.progressM;
        if (progress < previous - 10) {
          progress = Math.min(totalM, previous + 5);
          monotonicFixes += 1;
        }
        station.progressM = progress;
        station.matchDistM = projection.distM;
        previous = progress;
        previousSegment = projection.segmentIndex;
      }
    }
    if (station.progressM !== null) previous = Math.max(previous, station.progressM);
  }
  if (monotonicFixes > 0) flags.push(`monotonic_fixes=${monotonicFixes}`);

  const result = fillInterpolated(provisional, totalM);
  const missingCoords = result.filter((station) => station.geom !== "projected").length;
  if (missingCoords > 0) flags.push(`interpolated_stations=${missingCoords}`);

  // 极端情况下插值仍可能倒退（重复站名/环线），最后再兜一次底。
  let last = 0;
  for (const station of result) {
    if (station.progressM < last) station.progressM = last;
    last = station.progressM;
  }
  const span = result[result.length - 1]!.progressM - result[0]!.progressM;
  if (span < 50) {
    flags.push("geometry=no_span");
    return {
      company: input.company,
      lineId: input.lineId,
      direction: input.direction,
      name: input.name,
      totalM,
      points,
      xy,
      cum,
      stations: result,
      segments: [],
      flags,
      usable: false,
    };
  }

  const segments: GeoSegment[] = [];
  let zeroSegments = 0;
  for (let i = 0; i < result.length - 1; i += 1) {
    const dist = result[i + 1]!.progressM - result[i]!.progressM;
    if (dist < 1) zeroSegments += 1;
    segments.push({ fromIdx: result[i]!.index, toIdx: result[i + 1]!.index, distM: Math.max(0, dist) });
  }
  if (zeroSegments > 0) flags.push(`zero_length_segments=${zeroSegments}`);

  return {
    company: input.company,
    lineId: input.lineId,
    direction: input.direction,
    name: input.name,
    totalM,
    points,
    xy,
    cum,
    stations: result,
    segments,
    flags,
    usable: true,
  };
}

/** 把 GPS 点投影到线路，返回进度/离线距离/切线方位角。 */
export function projectOnLine(geometry: LineGeometry, point: GeoPoint, startSegment = 0): Projection | null {
  if (!geometry.usable) return null;
  return projectOnPolyline(geometry.points, geometry.xy, geometry.cum, point, startSegment);
}

/** 给定进度返回走向上的切线方位角（用于与 GPS 航向比对）。 */
export function bearingAtProgress(geometry: LineGeometry, progressM: number): number | null {
  if (geometry.points.length < 2) return null;
  const clamped = Math.max(0, Math.min(geometry.totalM, progressM));
  let lo = 0;
  let hi = geometry.cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (geometry.cum[mid]! <= clamped) lo = mid;
    else hi = mid;
  }
  const a = geometry.points[lo]!;
  const b = geometry.points[lo + 1]!;
  return bearingDegrees(a, b);
}

/** 线路进度 → 站序下标（0 基）；返回最后一个 progress <= progressM 的站。 */
export function stationIndexAtProgress(geometry: LineGeometry, progressM: number): number {
  let result = 0;
  for (let i = 0; i < geometry.stations.length; i += 1) {
    if (geometry.stations[i]!.progressM <= progressM + 1) result = i;
    else break;
  }
  return result;
}

/** 站序（1 基）→ 站数组下标；找不到返回 -1。 */
export function stationArrayIndex(geometry: LineGeometry, stationIndex: number): number {
  return geometry.stations.findIndex((station) => station.index === stationIndex);
}

export function geometryToJSON(geometry: LineGeometry): {
  stationProgress: number[];
  segments: GeoSegment[];
  totalM: number;
  flags: string[];
} {
  return {
    stationProgress: geometry.stations.map((station) => Math.round(station.progressM * 10) / 10),
    segments: geometry.segments,
    totalM: Math.round(geometry.totalM * 10) / 10,
    flags: geometry.flags,
  };
}
