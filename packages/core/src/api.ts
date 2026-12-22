/**
 * 统一 API 网关的响应契约（Worker 产出，React 前端消费）。
 * 所有响应都是 JSON，除下表注明外均为 GET。
 *
 * GET  /api/health                          健康检查 + 各源配置
 * GET  /api/companies                       9 家公司元数据（含 3 家 unavailable 的原因）
 * GET  /api/lines?company=01|all&q=         线路列表（q 在服务端做本地名称过滤）
 * GET  /api/line?company=01&lineId=xxx&direction=0
 *                                            线路详情（站点 + 轨迹）
 * GET  /api/realtime?company=01&lineId=xxx&direction=0
 *                                            实时车辆
 * GET  /api/station?company=01&stationId=xxx 或 &stationName=火车站
 *                                            站点实时（多线路到站 + 车辆）
 * GET  /api/search?q=火车站&company=all      站点模糊搜索 + 线路名匹配
 * GET  /api/live?company=01|02|04|05|07|08|all
 *                                            首页实时看板：按公司扫描在线车辆（有缓存、可能只扫部分线路）
 *
 * 约定：
 * - 成功 { ok:true, data, meta }；失败 { ok:false, error, meta }
 * - 聚合类接口（company=all）允许部分失败：meta.partial 列出失败的源
 * - 错误码：BAD_REQUEST / NOT_FOUND / UPSTREAM / TIMEOUT / INTERNAL / UNSUPPORTED
 */

import type {
  Arrival,
  CompanyId,
  CompanyMeta,
  Direction,
  LineDetail,
  LineSummary,
  StationArrivalResult,
  StationInfo,
  Vehicle,
} from "./types.ts";

export interface ApiError {
  code: "BAD_REQUEST" | "NOT_FOUND" | "UPSTREAM" | "TIMEOUT" | "INTERNAL" | "UNSUPPORTED";
  message: string;
  company?: CompanyId;
  /** 上游错误细分：network/timeout/http/parse/schema */
  upstreamKind?: string;
  upstreamStatus?: number;
}

export interface ApiMeta {
  /** 响应生成时刻 */
  fetchedAt: string;
  durationMs: number;
  /** 是否命中本地缓存（true 时不代表源站当前状态） */
  cached?: boolean;
  /** 聚合请求中失败的源 */
  partial?: Array<{ company: CompanyId; error: ApiError }>;
}

export interface ApiOk<T> {
  ok: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErr {
  ok: false;
  error: ApiError;
  meta: ApiMeta;
}

export type ApiResponse<T> = ApiOk<T> | ApiErr;

export interface HealthData {
  name: string;
  version: string;
  time: string;
  companies: Array<{ id: CompanyId; short: string; status: string; family: string }>;
}

export interface CompaniesData {
  companies: CompanyMeta[];
}

export interface CompanyLinesItem {
  company: CompanyId;
  short: string;
  lines: LineSummary[];
  error?: ApiError;
}

export interface LinesData {
  items: CompanyLinesItem[];
  totalLines: number;
}

export interface RealtimeData {
  company: CompanyId;
  lineId: string;
  direction: Direction;
  vehicles: Vehicle[];
}

/** 首页「实时看板」：一次请求聚合某公司的当前在线车辆（按公司限制扫描线路数） */
export interface LiveCompanyItem {
  company: CompanyId;
  short: string;
  vehicles: Vehicle[];
  /** 实际扫描的物理线路数 */
  linesScanned: number;
  /** 该公司线路总数 */
  linesTotal: number;
  /** 是否只扫了部分线路 */
  partial: boolean;
  /** 该公司不适合首页扫描时的说明（05 站级数据 / 07 方向太多） */
  unsupportedReason?: string;
  error?: ApiError;
}

export interface LiveData {
  items: LiveCompanyItem[];
  totalVehicles: number;
  updatedAt: string;
}

export interface StationQueryData extends StationArrivalResult {
  company: CompanyId;
  /** 到站预测（部分源没有） */
  arrivals: Arrival[];
}

export interface SearchCompanyItem {
  company: CompanyId;
  short: string;
  stations: StationInfo[];
  lines: LineSummary[];
  error?: ApiError;
}

export interface SearchData {
  query: string;
  items: SearchCompanyItem[];
}

export type { LineDetail, LineSummary, StationInfo, Vehicle, Arrival, CompanyMeta, Direction, CompanyId };
