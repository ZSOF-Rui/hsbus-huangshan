/** 合成一条东西向直线测试线路：4 站，总长约 3.9km，供几何/行程/ETA 单测使用。 */
import { buildLineGeometry } from "../../src/prediction/geometry.ts";
import type { LineGeometry } from "../../src/prediction/geometry.ts";
import type { CompanyId } from "../../src/types.ts";

const WEST = 118.3;
const EAST = 118.34;
const LAT = 29.72;
const TOTAL_APPROX_M = 3866;
const STATION_PROGRESS = [0, 1300, 2600, 3866] as const;

/** 线路上某个进度对应的经纬度；offsetNorthM 用于制造离线点。 */
export function pointAt(progressM: number, offsetNorthM = 0): { lng: number; lat: number } {
  return {
    lng: WEST + (progressM / TOTAL_APPROX_M) * (EAST - WEST),
    lat: LAT + offsetNorthM / 111_320,
  };
}

export interface SyntheticOptions {
  noStationCoords?: boolean;
  polyline?: boolean;
  company?: CompanyId;
}

export function syntheticLine(options: SyntheticOptions = {}): LineGeometry {
  const polyline =
    options.polyline === false
      ? []
      : Array.from({ length: 21 }, (_, index) => ({
          lng: WEST + ((EAST - WEST) * index) / 20,
          lat: LAT,
        }));
  const stations = STATION_PROGRESS.map((progress, index) => ({
    name: `S${index + 1}`,
    seq: index + 1,
    point: options.noStationCoords ? { lng: 0, lat: 0 } : pointAt(progress),
    noCoord: options.noStationCoords === true,
  }));
  return buildLineGeometry({
    company: options.company ?? "01",
    lineId: "TEST1",
    direction: 0,
    name: "测试线",
    stations,
    polyline,
  });
}

/** 沿线路按固定间距生成 GPS 帧（用于行程重建）。 */
export function rideFrames(options: {
  stepM?: number;
  stepS?: number;
  startTs?: number;
  dwellAtM?: number;
  offsetNorthM?: number;
} = {}): Array<{ ts: number; point: { lng: number; lat: number } }> {
  const stepM = options.stepM ?? 200;
  const stepS = options.stepS ?? 30;
  const startTs = options.startTs ?? Date.parse("2026-10-28T08:00:00+08:00");
  const dwellAtM = options.dwellAtM ?? 1300;
  const offsetNorthM = options.offsetNorthM ?? 0;

  const progressList: number[] = [];
  let progress = 0;
  while (progress < TOTAL_APPROX_M) {
    progressList.push(progress);
    const next = Math.min(TOTAL_APPROX_M, progress + stepM);
    // 让停站点精确落在站上：插入两帧同进度（到达/离开）
    if (dwellAtM > 0 && progress < dwellAtM && next > dwellAtM) {
      progressList.push(dwellAtM, dwellAtM);
    }
    progress = next;
  }
  if (progressList[progressList.length - 1] !== TOTAL_APPROX_M) progressList.push(TOTAL_APPROX_M);

  return progressList.map((value, index) => ({
    ts: startTs + index * stepS * 1000,
    point: pointAt(value, offsetNorthM),
  }));
}

export const SYNTH_TOTAL_M = TOTAL_APPROX_M;
export const SYNTH_STATION_PROGRESS = STATION_PROGRESS;
