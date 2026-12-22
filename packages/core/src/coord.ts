/**
 * 坐标系转换：BD-09（百度）/ WGS-84（GPS）/ GCJ-02（高德、腾讯、国内通用）。
 *
 * 本项目内部一律用 GCJ-02：
 * - 01 黄山公交：源站给的就是 GCJ-02（高德底图）
 * - 02 徽安行：站点同时给 GCJ-02(longitude/latitude) 与 BD-09(bdlog/bdlat)，取 GCJ-02
 * - 04/08 恒宇：百度地图页 + `BMap.Convertor.translate(point, 0, …)`，0 = BD-09→GCJ-02，
 *   源站车辆坐标是 BD-09，必须本地转换（HANDOFF 6.4）
 * - 05 休宁：页面不输出坐标，站点只有名称（无坐标可用）
 *
 * 算法即业界通用的 GCJ-02 偏移公式（克拉索夫斯基椭球），误差 < 1m，足够公交点位展示。
 */

import type { GeoPoint } from "./types.ts";

const PI = Math.PI;
/** 克拉索夫斯基椭球长半轴 */
const SEMI_MAJOR_AXIS = 6378245.0;
/** 第一偏心率平方 */
const ECCENTRICITY_SQUARED = 0.00669342162296594323;

const X_PI = (PI * 3000.0) / 180.0;

export function outOfChina(point: GeoPoint): boolean {
  const { lng, lat } = point;
  return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

/** WGS-84 → GCJ-02（GPS 原始坐标转高德坐标） */
export function wgs84ToGcj02(point: GeoPoint): GeoPoint {
  if (outOfChina(point)) return { ...point };
  const dLatRaw = transformLat(point.lng - 105.0, point.lat - 35.0);
  const dLngRaw = transformLng(point.lng - 105.0, point.lat - 35.0);
  const radLat = (point.lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - ECCENTRICITY_SQUARED * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const dLat = (dLatRaw * 180.0) / (((SEMI_MAJOR_AXIS * (1 - ECCENTRICITY_SQUARED)) / (magic * sqrtMagic)) * PI);
  const dLng = (dLngRaw * 180.0) / ((SEMI_MAJOR_AXIS / sqrtMagic) * Math.cos(radLat) * PI);
  return { lng: point.lng + dLng, lat: point.lat + dLat };
}

/** GCJ-02 → WGS-84（反解，一次近似即可满足公交点位精度） */
export function gcj02ToWgs84(point: GeoPoint): GeoPoint {
  if (outOfChina(point)) return { ...point };
  const gcj = wgs84ToGcj02(point);
  return { lng: point.lng * 2 - gcj.lng, lat: point.lat * 2 - gcj.lat };
}

/** GCJ-02 → BD-09（高德/腾讯坐标转百度坐标） */
export function gcj02ToBd09(point: GeoPoint): GeoPoint {
  if (outOfChina(point)) return { ...point };
  const z = Math.sqrt(point.lng * point.lng + point.lat * point.lat) + 0.00002 * Math.sin(point.lat * X_PI);
  const theta = Math.atan2(point.lat, point.lng) + 0.000003 * Math.cos(point.lng * X_PI);
  return { lng: z * Math.cos(theta) + 0.0065, lat: z * Math.sin(theta) + 0.006 };
}

/** BD-09 → GCJ-02（恒宇 04/08 车辆坐标必须走这一步） */
export function bd09ToGcj02(point: GeoPoint): GeoPoint {
  if (outOfChina(point)) return { ...point };
  const x = point.lng - 0.0065;
  const y = point.lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI);
  return { lng: z * Math.cos(theta), lat: z * Math.sin(theta) };
}

/** 球面距离（米），用于「距站 X 米」与最近站判断 */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const radius = 6371008.8;
  const toRad = (deg: number) => (deg * PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 判断坐标是否明显无效（0,0 或非数字） */
export function isValidPoint(point: Partial<GeoPoint> | undefined | null): point is GeoPoint {
  if (!point) return false;
  const { lng, lat } = point;
  if (typeof lng !== "number" || typeof lat !== "number") return false;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  if (lng === 0 && lat === 0) return false;
  return lng > -180 && lng < 180 && lat > -90 && lat < 90;
}

/** 解析源站坐标（字符串/数字混用，取有效值） */
export function parsePoint(lng: unknown, lat: unknown): GeoPoint | null {
  const l = typeof lng === "number" ? lng : Number.parseFloat(String(lng ?? ""));
  const a = typeof lat === "number" ? lat : Number.parseFloat(String(lat ?? ""));
  const point = { lng: l, lat: a };
  return isValidPoint(point) ? point : null;
}
