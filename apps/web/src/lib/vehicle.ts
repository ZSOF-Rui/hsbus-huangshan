/** 展示层：车辆卡片、到站预测与地图气泡共用的 HTML/文案 */
import type { Direction, GeoPoint, StationInfo, Vehicle } from "@hsbus/core/types";
import { directionLabel, escapeHtml, formatClock, formatRelativeTime, formatSpeed, isValidGeoPoint } from "./format.ts";

/**
 * 车牌展示规则（车辆卡片、地图气泡、到站预测、在车列表共用一份，
 * 避免同一编号在一处写 `hz008`、另一处写 `车号 hz008` 被当成两台车）：
 * - 没有 plate → `车号 <车辆 id>`
 * - 真车牌（皖J90021 这类中文+字母开头）原样显示
 * - 02 的 plate 是自编号（hz008）、05 的 D09869D 也不是标准车牌 → 显示为 `车号 hz008`
 */
export function plateLabel(plate: string | undefined, fallbackId?: string): string {
  const value = plate?.trim();
  if (!value) return fallbackId?.trim() ? `车号 ${fallbackId.trim()}` : "";
  return /^[\u4e00-\u9fa5][A-Z]/.test(value) ? value : `车号 ${value}`;
}

export function vehiclePlateLabel(vehicle: Vehicle): string {
  return plateLabel(vehicle.plate, vehicle.id);
}

export interface VehicleLineRef {
  /** 线路 nativeId（详情路由/接口用，不是传输层全局 id） */
  nativeId: string;
  direction: Direction;
}

/**
 * 从 `vehicle.lineId`（约定形如 `01:guid:0`）解析线路 nativeId 与方向：
 * 中间所有段拼回 nativeId（05 的线路标识是线路名，可能含冒号），最后一段 0/1 作方向。
 * 解析失败返回 null，调用方不要跳转（避免把车辆/站点 id 当成线路 id）。
 */
export function parseVehicleLineRef(vehicle: Vehicle): VehicleLineRef | null {
  const raw = vehicle.lineId?.trim();
  if (!raw) return null;
  const parts = raw.split(":");
  if (parts.length < 3) return null;
  const nativeId = parts.slice(1, -1).join(":").trim();
  const tail = parts[parts.length - 1]?.trim();
  if (!nativeId) return null;
  if (tail !== "0" && tail !== "1") return null;
  return { nativeId, direction: tail === "1" ? 1 : 0 };
}

/** 两点大圆距离（米）：车辆坐标与站点的匹配用，精度足够 */
function metersBetween(a: GeoPoint, b: GeoPoint): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/**
 * 源站偶尔把多辆车的当前站写成同一个站（01 白天实测：车在中间站，CurrentStationName 却是终点站）。
 * 这里只在「上报站离车辆坐标 >1km，且最近站明显更近」时改成最近站，其余情况原样保留（不伪造）。
 *
 * 改写当前位置时，站名/站序/站点 id/上一站必须一起改，且上一站取自**改写后**那个站的前一站：
 * 曾经按「几何最近站」推上一站而不改当前位置，卡片会出现
 * 「当前位置：区示范幼儿园（源站报的）· 上一站：桑园小区西门（按另一站推的）」这种自己跟自己矛盾。
 * 源站给的两个字段本身成对（白天实测 4 辆车的 Previous 正好是 Current 的前一站）时一律原样保留。
 *
 * 调用方（LineDetailView）必须把结果同时给车辆卡片、地图打点/气泡和站点列表，
 * 否则同一辆车会在两个地方显示两个「当前位置」。
 */
export function normalizeVehiclesToStations(vehicles: Vehicle[], stations: StationInfo[]): Vehicle[] {
  const coordStations = stations.filter((station) => isValidGeoPoint(station.point));
  if (coordStations.length === 0 || vehicles.length === 0) return vehicles;

  return vehicles.map((vehicle) => {
    if (!isValidGeoPoint(vehicle.point)) return vehicle;
    let nearest = coordStations[0]!;
    let best = metersBetween(vehicle.point, nearest.point);
    for (const station of coordStations) {
      const d = metersBetween(vehicle.point, station.point);
      if (d < best) {
        best = d;
        nearest = station;
      }
    }
    if (best > 3_000) return vehicle; // 车辆坐标本身不可靠/离线太远，不修正
    const reported = vehicle.currentStationName
      ? coordStations.find((station) => station.name === vehicle.currentStationName)
      : undefined;
    const reportedDist = reported ? metersBetween(vehicle.point, reported.point) : Number.POSITIVE_INFINITY;
    const reportedMissing = vehicle.currentStationName !== undefined && reported === undefined;
    if (!((reported !== undefined && reportedDist > 1_000 && best < reportedDist - 500) || (reportedMissing && best < 1_500))) {
      return vehicle;
    }
    const previous = stations.find((station) => station.seq === nearest.seq - 1);
    return {
      ...vehicle,
      currentStationName: nearest.name,
      currentStationId: nearest.nativeId,
      ...(previous ? { previousStationName: previous.name } : {}),
      stopIndex: nearest.seq,
      extra: {
        ...(vehicle.extra ?? {}),
        sourceStationName: vehicle.currentStationName,
        sourcePreviousStationName: vehicle.previousStationName,
      },
    };
  });
}

export interface VehicleCardInfo {
  /** 车牌号/车号（大、粗） */
  plate: string;
  /** 当前位置：xx · 上一站：yy */
  location: string;
  /** 速度（04/08 有） */
  speed?: string;
  /** 更新于 xx 秒前 */
  updated?: string;
  /** 方向原样透传（0=上行/1=下行），文案与箭头由 format.ts 的 directionLabel/directionArrow 统一给 */
  direction: Direction;
  /** 有合法 GCJ-02 坐标时才可点击聚焦（05 无坐标不可点） */
  hasCoords: boolean;
}

export function vehicleCardInfo(vehicle: Vehicle): VehicleCardInfo {
  const locationParts: string[] = [];
  if (vehicle.currentStationName) {
    locationParts.push(`当前位置：${vehicle.currentStationName}`);
  } else if (typeof vehicle.stopIndex === "number") {
    locationParts.push(`当前位置：第 ${vehicle.stopIndex} 站`);
  } else {
    locationParts.push("位置未知");
  }
  if (vehicle.previousStationName) {
    locationParts.push(`上一站：${vehicle.previousStationName}`);
  }

  const info: VehicleCardInfo = {
    plate: vehiclePlateLabel(vehicle),
    location: locationParts.join(" · "),
    direction: vehicle.direction,
    hasCoords: isValidGeoPoint(vehicle.point),
  };
  if (typeof vehicle.speed === "number" && Number.isFinite(vehicle.speed)) {
    info.speed = formatSpeed(vehicle.speed);
  }
  const stamp = vehicle.recordedAt ?? vehicle.capturedAt;
  if (stamp) info.updated = formatRelativeTime(stamp);
  return info;
}

/**
 * 地图 InfoWindow 的车辆详情。
 * 与 vehicleCardInfo 读同一批字段、放在同一个模块里：气泡曾经自己渲染一份，
 * 结果同一辆车卡片写「上一站 A」、气泡写「上一站 B」，两边各说一套。
 */
export function vehicleInfoHtml(vehicle: Vehicle, lineName: string): string {
  const rows: string[] = [
    `<div class="veh-info-title">${escapeHtml(vehiclePlateLabel(vehicle))}</div>`,
    `<div class="veh-info-row">线路：${escapeHtml(vehicle.lineName ?? lineName)}</div>`,
    `<div class="veh-info-row">方向：${directionLabel(vehicle.direction)}</div>`,
  ];
  if (vehicle.currentStationName) {
    rows.push(`<div class="veh-info-row">当前位置：${escapeHtml(vehicle.currentStationName)}</div>`);
  } else if (typeof vehicle.stopIndex === "number") {
    rows.push(`<div class="veh-info-row">当前位置：第 ${vehicle.stopIndex} 站</div>`);
  }
  if (vehicle.previousStationName) {
    rows.push(`<div class="veh-info-row">上一站：${escapeHtml(vehicle.previousStationName)}</div>`);
  }
  if (typeof vehicle.speed === "number") {
    rows.push(`<div class="veh-info-row">速度：${formatSpeed(vehicle.speed)}</div>`);
  }
  if (vehicle.recordedAt) {
    rows.push(`<div class="veh-info-row">源站时间：${formatClock(vehicle.recordedAt)}</div>`);
  }
  rows.push(`<div class="veh-info-row veh-info-muted">抓取时间：${formatClock(vehicle.capturedAt)}</div>`);
  return `<div class="veh-info">${rows.join("")}</div>`;
}
