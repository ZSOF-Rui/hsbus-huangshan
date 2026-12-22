/** 站点 extra 里的「车辆标注」（05 休宁：无 GPS，源站只给“某站有几辆车 + 车牌”） */
import type { StationInfo } from "@hsbus/core/types";
import { plateLabel } from "./vehicle.ts";

export interface StationVehicleMark {
  /** 该站车辆数（vehicleCount） */
  count: number;
  /** 车牌（05 源站形如 D09869D） */
  plate?: string;
  /** 源站原文「1 辆车」，排障/兜底用 */
  cell2Text?: string;
  /** 源站原文车牌单元格，排障/兜底用 */
  cell4Text?: string;
}

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** 读取站点 extra 中的车辆标注；没有相关字段时返回 null（不渲染任何 badge） */
export function readStationVehicleMark(station: StationInfo): StationVehicleMark | null {
  const extra = station.extra;
  if (!extra) return null;
  const count = toFiniteNumber(extra.vehicleCount);
  const plate = readText(extra.plate);
  const cell2Text = readText(extra.cell2Text);
  const cell4Text = readText(extra.cell4Text);
  if (count === undefined && plate === undefined && cell2Text === undefined && cell4Text === undefined) {
    return null;
  }
  const mark: StationVehicleMark = { count: count ?? 0 };
  if (plate !== undefined) mark.plate = plate;
  if (cell2Text !== undefined) mark.cell2Text = cell2Text;
  if (cell4Text !== undefined) mark.cell4Text = cell4Text;
  return mark;
}

/** 站点行 badge 文案：`1 辆车 · 车号 D09869D`（车牌口径与车辆卡片一致） */
export function stationVehicleSummary(mark: StationVehicleMark): string {
  const countText = mark.count > 0 ? `${mark.count} 辆车` : (mark.cell2Text ?? "有车辆");
  const plateText = mark.plate !== undefined ? plateLabel(mark.plate) : "";
  return plateText === "" ? countText : `${countText} · ${plateText}`;
}

/** 整条线路所有站点 vehicleCount 之和（05 的在线车辆说明用） */
export function totalStationVehicleCount(stations: readonly StationInfo[]): number {
  let total = 0;
  for (const station of stations) {
    const mark = readStationVehicleMark(station);
    if (mark) total += mark.count;
  }
  return total;
}
