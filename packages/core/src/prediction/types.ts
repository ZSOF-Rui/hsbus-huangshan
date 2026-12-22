/** 监测/预测内部类型（不进入对外 api.ts 契约）。 */
import type { CompanyId, Direction, GeoPoint } from "../types.ts";
import type { LineGeometry } from "./geometry.ts";

export type DayType = "weekday" | "weekend" | "holiday";

export interface ObservationInput {
  id?: number;
  /** 采集时刻（epoch ms） */
  ts: number;
  company: CompanyId;
  lineId: string;
  direction: Direction;
  vehicleKey: string;
  plate?: string;
  point: GeoPoint;
  speedSrc?: number;
  stopIndexSrc?: number;
  currentStation?: string;
  prevStation?: string;
  bearing?: number;
  source?: "gps" | "station05" | "station09";
  flags?: string[];
}

export interface MatchedObservation extends ObservationInput {
  matchDistM: number | null;
  progressM: number | null;
  /** 相邻帧差分速度（km/h） */
  measuredSpeed?: number;
  offRoute: boolean;
  flags: string[];
}

export interface SmoothedFrame {
  ts: number;
  progressM: number;
  matchDistM: number | null;
  flags: string[];
}

export interface TripStationTime {
  /** 1 起始站序 */
  index: number;
  /** epoch ms；未观测到为 null */
  arrivedAt: number | null;
  departedAt: number | null;
  /** 相对行程开始的秒数 */
  arrivalS: number | null;
  departureS: number | null;
  flags: string[];
}

export interface TripSegmentPass {
  fromIdx: number;
  toIdx: number;
  departedAt: number;
  arrivedAt: number;
  runS: number;
  dwellBeforeS: number;
  distM: number;
  flags: string[];
}

export interface ReconstructedTrip {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  vehicleKey: string;
  plate?: string;
  geometry: LineGeometry;
  startedAt: number;
  endedAt: number;
  status: "complete" | "partial" | "short" | "deadhead";
  flags: string[];
  obsCount: number;
  frames: SmoothedFrame[];
  stationTimes: TripStationTime[];
  segments: TripSegmentPass[];
}

export interface SegmentSample {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  fromIdx: number;
  serviceDate: string;
  dayType: DayType;
  bucket: number;
  departedAt: number;
  runS: number;
  distM: number;
  flags: string[];
}

export interface DwellSample {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  stationIdx: number;
  serviceDate: string;
  dayType: DayType;
  bucket: number;
  dwellS: number;
  flags: string[];
}

export interface SegmentStat {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  fromIdx: number;
  dayType: DayType;
  bucket: number;
  n: number;
  nEff: number;
  distM: number;
  p50S: number;
  p85S: number;
  p95S: number;
  meanLog: number;
  sdLog: number;
  source: "observed" | "shrunk";
}

export interface DwellStat {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  stationIdx: number;
  dayType: DayType;
  bucket: number;
  n: number;
  nEff: number;
  p50S: number;
  p85S: number;
  meanLog: number;
  sdLog: number;
  source: "observed" | "shrunk";
}

export interface ModelSegment {
  fromIdx: number;
  toIdx: number;
  distM: number;
  /** 每个 dayType 的半小时桶；只存有样本的桶，缺失由运行时用线路兜底 */
  stats: Record<DayType, Record<number, [number, number, number, number]>>;
}

export interface ModelDwell {
  stationIdx: number;
  /** 每个 dayType 的半小时桶；只存有样本的桶，缺失由运行时用线路兜底 */
  stats: Record<DayType, Record<number, [number, number, number]>>;
}

export interface EtaLineModel {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  name: string;
  totalM: number;
  stationIdx: number[];
  stationProgress: number[];
  stationNames: string[];
  segments: ModelSegment[];
  dwell: ModelDwell[];
  /** 全线每公里平均运行秒数（无分桶样本时兜底） */
  fallbackPerKmS: number;
  /** 全线平均停站秒数 */
  fallbackDwellS: number;
  flags: string[];
}

export interface EtaModel {
  generatedAt: string;
  lines: Record<string, EtaLineModel>;
}

export interface EtaPrediction {
  p50S: number;
  p80LowS: number;
  p80HighS: number;
  p90S: number;
  /** 预测依据：filter+history / history / fallback_speed ... */
  basis: string;
  flags: string[];
  stopsAhead: number;
}
