import type { FetchLike } from "./fetch-types.ts";
import type { TtlCache } from "./cache.ts";
import type {
  Arrival,
  CompanyId,
  CompanyMeta,
  Direction,
  LineDetail,
  LineSummary,
  StationInfo,
  Vehicle,
} from "./types.ts";

/** 适配器每次调用拿到的上下文（依赖注入，方便单测离线跑） */
export interface AdapterContext {
  fetch: FetchLike;
  now: () => number;
  /** 共享 TTL 缓存，适配器自己决定 key 与 TTL */
  cache: TtlCache;
  /** 可选的取消信号（网关超时用） */
  signal?: AbortSignal;
  log?: (event: string, data?: Record<string, unknown>) => void;
}

export interface AdapterConfig {
  company: CompanyId;
  /** 源站根地址，含协议与端口，末尾带 / 或不带均可（适配器内部归一） */
  baseUrl: string;
  /** 覆盖 fetch（测试用） */
  fetchImpl?: FetchLike;
}

/**
 * 厂商家族适配器接口。
 *
 * 约定：
 * - 坐标系一律输出 GCJ-02（高德可直接渲染）；源站是 BD-09/WGS-84 的由适配器转换。
 * - 方法内部处理鉴权、分页、参数拼装、脏数据清洗；失败抛 UpstreamError。
 * - `nativeId` 是源站标识，网关对外用 `id = company:nativeId:direction`。
 */
export interface BusAdapter {
  readonly company: CompanyId;
  readonly meta: CompanyMeta;
  /** 全量线路（双向记录各自一条 LineSummary） */
  listLines(ctx: AdapterContext): Promise<LineSummary[]>;
  /** 线路详情：站点 + 轨迹 */
  getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail>;
  /** 实时车辆位置 */
  getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]>;
  /** 站点名模糊搜索（源站支持时实现） */
  searchStations?(query: string, ctx: AdapterContext): Promise<StationInfo[]>;
  /** 站点级到站预测（源站支持时实现） */
  getStationArrivals?(stationNativeId: string, ctx: AdapterContext): Promise<{
    vehicles: Vehicle[];
    arrivals: Arrival[];
  }>;
}

export type AdapterFactory = (config: AdapterConfig) => BusAdapter;

/** 把 `baseUrl` 与路径拼成完整 URL（避免双斜杠） */
export function joinUrl(baseUrl: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}${p}`;
}

/** 归一化时间戳（毫秒）→ ISO；无效值回退到 ctx.now() */
export function isoTime(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

export function directionOf(value: unknown, fallback: Direction = 0): Direction {
  if (value === 0 || value === "0" || value === false) return 0;
  if (value === 1 || value === "1" || value === true) return 1;
  return fallback;
}
