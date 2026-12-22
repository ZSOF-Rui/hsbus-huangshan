/**
 * 站点坐标补全表（源站不给坐标的公司用：05 由 `data/xiuning-station-coords.ts` 提供，04/07/08 由 `data/dump-*.ts` 提供）。
 *
 * 这些源站（05 的 ASP.NET 页面、04/08 的恒宇、07 的国朗）只给站名、不给经纬度。
 * 高德「Web服务」key 离线批量地理编码 + 走廊复核后写成静态表，运行时按站名精确匹配补上坐标 ——
 * 这样线上/Worker 不需要任何地图 API 调用，也不消耗配额。
 *
 * 表为空（或没有该站名）时保持原样：point={0,0} + extra.noCoord=true。
 */
import type { GeoPoint, StationInfo } from "../types.ts";

export interface StationCoordEntry {
  lng: number;
  lat: number;
}

export interface StationCoordFile {
  generatedAt?: string | null;
  source?: string;
  city?: string;
  stations?: Record<string, StationCoordEntry>;
}

function isValidLngLat(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng > 73 &&
    lng < 136 &&
    lat > 3 &&
    lat < 54
  );
}

/** 把 JSON 文件内容转成「站名 → 坐标」表；脏数据直接跳过，不编造 */
export function loadStationCoords(raw: unknown): Map<string, GeoPoint> {
  const table = new Map<string, GeoPoint>();
  if (!raw || typeof raw !== "object") return table;
  const file = raw as StationCoordFile;
  const entries = file.stations;
  if (!entries || typeof entries !== "object") return table;
  for (const [name, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== "object") continue;
    const lng = Number(entry.lng);
    const lat = Number(entry.lat);
    if (!isValidLngLat(lng, lat)) continue;
    table.set(name.trim(), { lng, lat });
  }
  return table;
}

/** 给单个站点补坐标（命中则替换 point、去掉 noCoord、extra 里记录来源） */
export function withStationCoords(station: StationInfo, table: Map<string, GeoPoint>): StationInfo {
  const point = table.get(station.name.trim());
  if (!point) return station;
  const { noCoord: _noCoord, ...restExtra } = station.extra ?? {};
  return {
    ...station,
    point,
    extra: { ...restExtra, coordSource: "amap-geocode" },
  };
}
