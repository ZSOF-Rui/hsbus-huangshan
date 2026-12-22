/** 展示层格式化工具：时间、方向、ETA、坐标有效性、错误文案、HTML 转义 */
import type { Arrival, Direction, GeoPoint } from "@hsbus/core/types";
import { ApiError } from "./api-error.ts";

/**
 * 方向：全项目唯一口径 0=上行、1=下行（AGENTS 规则 3，各适配器已把源站的 1/2、direct 0/1 归一到这里）。
 * 文案、箭头、配色一律从这三个函数取，别再各自写 `direction === 0 ? …`，否则又会出现文字和图标反着来。
 */
export function directionLabel(direction: Direction | undefined): string {
  if (direction === 0) return "上行";
  if (direction === 1) return "下行";
  return "方向未知";
}

/** 方向箭头：上行朝上、下行朝下；方向未知按上行画（源站没给方向时线路页仍是上行视角） */
export function directionArrow(direction: Direction | undefined): string {
  return direction === 1 ? "▼" : "▲";
}

/** 方向配色类名后缀（is-up 绿 / is-down 橙） */
export function directionClass(direction: Direction | undefined): string {
  return direction === 1 ? "is-down" : "is-up";
}

const CLOCK_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function toDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** HH:mm:ss，源站时间不可解析时返回「—」 */
export function formatClock(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? CLOCK_FORMATTER.format(date) : "—";
}

/** MM-DD HH:mm */
export function formatDateTime(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? DATE_TIME_FORMATTER.format(date) : "—";
}

/** 相对时间：刚刚 / x 秒前 / x 分钟前 / HH:mm:ss（车辆「更新于」用） */
export function formatRelativeTime(
  value: string | number | null | undefined,
  now = Date.now(),
): string {
  const date = toDate(value);
  if (!date) return "—";
  const diffMs = now - date.getTime();
  if (diffMs < 0) return formatClock(date.getTime());
  const seconds = Math.round(diffMs / 1000);
  if (seconds < 10) return "刚刚";
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  return formatClock(date.getTime());
}

/** 到站预测文案：优先用源站原文，其次 ETA 秒数，最后距离 */
export function formatEta(arrival: Arrival): string {
  if (arrival.etaText && arrival.etaText.trim()) return arrival.etaText.trim();
  if (typeof arrival.etaSeconds === "number" && Number.isFinite(arrival.etaSeconds)) {
    const seconds = Math.max(0, Math.round(arrival.etaSeconds));
    if (seconds < 60) return "即将到站";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `约 ${minutes} 分钟`;
    return `约 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  }
  if (typeof arrival.distanceM === "number" && Number.isFinite(arrival.distanceM)) {
    return `距站约 ${Math.round(arrival.distanceM)} 米`;
  }
  return "暂无到站时间";
}

export function formatSpeed(speed: number | undefined): string {
  if (typeof speed !== "number" || !Number.isFinite(speed)) return "—";
  return `${Math.round(speed)} km/h`;
}

/** 坐标有效性：0,0 / NaN / 越界都视为无坐标（源站不下发、离线表没补上的站点就是这种） */
export function isValidGeoPoint(point: GeoPoint | null | undefined): point is GeoPoint {
  if (!point) return false;
  const { lng, lat } = point;
  if (typeof lng !== "number" || typeof lat !== "number") return false;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  if (lng === 0 && lat === 0) return false;
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
}

/** 统一错误文案 */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "未知错误";
}

/** 外部 AbortController 取消时（组件卸载/切参数）不应该显示为错误 */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** 拼进高德 Marker content / InfoWindow 的上游文本必须转义，防止源站脏数据注入 HTML */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
