/**
 * 统一 API 网关客户端（前端只调我们自己的 /api，绝不直连源站、不携带任何 token）。
 *
 * - 地址：`VITE_API_BASE`，留空走同源相对路径 `/api`（本地开发由 vite 反代到 8787）
 * - 超时：15s AbortController，超时/网络/解析错误都收敛成 `ApiError`（定义在 lib/api-error.ts）
 * - 信封：成功 `{ok:true,data,meta}`；失败 `{ok:false,error,meta}` → 抛 `ApiError`
 */
import type {
  ApiError as ApiErrorPayload,
  ApiMeta,
  CompaniesData,
  CompanyId,
  CompanyLinesItem,
  Direction,
  HealthData,
  LineDetail,
  LinesData,
  LiveData,
  RealtimeData,
  SearchData,
  StationQueryData,
} from "@hsbus/core/api";

const RAW_API_BASE = (import.meta.env.VITE_API_BASE ?? "").trim();
/** 网关根地址（不含末尾斜杠）；空串 = 同源 */
export const API_BASE: string = RAW_API_BASE.replace(/\/+$/, "");

/** 单次请求超时（毫秒） */
export const REQUEST_TIMEOUT_MS = 15_000;

import { ApiError, type ApiErrorCode } from "./lib/api-error.ts";

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function buildUrl(path: string, params: Record<string, string | number | undefined>): string {
  const url = new URL(`${API_BASE}/api${path}`, window.location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function readErrorPayload(value: unknown): ApiErrorPayload | undefined {
  if (!isRecord(value)) return undefined;
  const code = typeof value.code === "string" ? (value.code as ApiErrorCode) : "INTERNAL";
  const message = typeof value.message === "string" ? value.message : "网关返回错误";
  const payload: ApiErrorPayload = { code, message };
  if (typeof value.company === "string") payload.company = value.company as CompanyId;
  if (typeof value.upstreamKind === "string") payload.upstreamKind = value.upstreamKind;
  if (typeof value.upstreamStatus === "number") payload.upstreamStatus = value.upstreamStatus;
  return payload;
}

function fallbackMeta(): ApiMeta {
  return { fetchedAt: new Date().toISOString(), durationMs: 0 };
}

async function request<T>(
  path: string,
  params: Record<string, string | number | undefined> = {},
  options: RequestOptions = {},
): Promise<{ data: T; meta: ApiMeta }> {
  const url = buildUrl(path, params);
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const externalSignal = options.signal;
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abortFromExternal = (): void => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      throw new DOMException("请求已取消", "AbortError");
    }
    externalSignal.addEventListener("abort", abortFromExternal, { once: true });
  }

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      throw new ApiError(
        response.ok ? "网关响应不是合法 JSON" : `网关请求失败（HTTP ${response.status}）`,
        { code: "INTERNAL", status: response.status },
      );
    }
    if (!isRecord(parsed) || typeof parsed.ok !== "boolean") {
      throw new ApiError(
        response.ok ? "网关响应格式不符合接口契约" : `网关请求失败（HTTP ${response.status}）`,
        { code: "INTERNAL", status: response.status },
      );
    }
    const meta: ApiMeta = isRecord(parsed.meta) ? (parsed.meta as unknown as ApiMeta) : fallbackMeta();
    if (!response.ok) {
      const payload = readErrorPayload(parsed.error);
      if (payload) throw ApiError.fromPayload(payload, meta, response.status);
      throw new ApiError(`网关请求失败（HTTP ${response.status}）`, {
        code: "INTERNAL",
        status: response.status,
        meta,
      });
    }
    if (parsed.ok === false) {
      throw ApiError.fromPayload(readErrorPayload(parsed.error) ?? { code: "INTERNAL", message: "网关返回错误" }, meta);
    }
    return { data: parsed.data as T, meta };
  } catch (error: unknown) {
    if (error instanceof ApiError) throw error;
    if (timedOut) {
      throw new ApiError(`请求超时（${Math.round(timeoutMs / 1000)} 秒），请稍后重试`, {
        code: "TIMEOUT",
      });
    }
    if (externalSignal?.aborted) {
      throw error instanceof Error ? error : new DOMException("请求已取消", "AbortError");
    }
    throw new ApiError("网络请求失败：无法连接 API 网关，请检查网络或网关地址配置", {
      code: "INTERNAL",
    });
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

// ---------------------------------------------------------------------------
// 类型化接口
// ---------------------------------------------------------------------------

export async function getHealth(signal?: AbortSignal): Promise<HealthData> {
  const { data } = await request<HealthData>("/health", {}, { signal });
  return data;
}

export async function getCompanies(signal?: AbortSignal): Promise<CompaniesData> {
  const { data } = await request<CompaniesData>("/companies", {}, { signal });
  if (!Array.isArray(data.companies)) throw new ApiError("网关返回的公司列表格式异常", { code: "INTERNAL" });
  return data;
}

export interface CompanyLinesResult {
  item: CompanyLinesItem;
  meta: ApiMeta;
}

/** 单公司线路列表（首页按公司 Tab 懒加载 + 客户端缓存） */
export async function getCompanyLines(
  company: CompanyId,
  signal?: AbortSignal,
): Promise<CompanyLinesResult> {
  const { data, meta } = await request<LinesData>("/lines", { company }, { signal });
  const items = Array.isArray(data.items) ? data.items : [];
  const item = items.find((entry) => entry.company === company) ?? items[0];
  if (!item) throw new ApiError(`网关未返回 ${company} 的线路数据`, { code: "NOT_FOUND", company });
  if (item.error) throw ApiError.fromPayload(item.error, meta);
  return { item, meta };
}

/** 线路详情：站点 + 轨迹（GCJ-02） */
export async function getLine(
  company: CompanyId,
  lineId: string,
  direction: Direction,
  signal?: AbortSignal,
): Promise<LineDetail> {
  const { data } = await request<LineDetail>("/line", { company, lineId, direction }, { signal });
  return data;
}

/** 实时车辆（详情页 10s 轮询） */
export async function getRealtime(
  company: CompanyId,
  lineId: string,
  direction: Direction,
  signal?: AbortSignal,
): Promise<RealtimeData> {
  const { data } = await request<RealtimeData>("/realtime", { company, lineId, direction }, { signal });
  return data;
}

/** 首页实时看板：公司级在线车辆快照（网关按公司扫描线路并缓存 20s，refresh=1 绕过缓存） */
export async function getLive(options: {
  company: string;
  refresh?: boolean;
  /** full=1：扫全部线路（线路总览「每线在途几辆」用，网关缓存 60s） */
  full?: boolean;
  /** 分页：从第几条物理线路开始扫（实时车辆无限滚动用） */
  offset?: number;
  /** 分页：本次扫多少条物理线路（默认 12） */
  limit?: number;
  signal?: AbortSignal;
}): Promise<LiveData> {
  const { data } = await request<LiveData>(
    "/live",
    {
      company: options.company,
      refresh: options.refresh ? 1 : undefined,
      full: options.full ? 1 : undefined,
      offset: options.offset !== undefined ? options.offset : undefined,
      limit: options.limit !== undefined ? options.limit : undefined,
    },
    { signal: options.signal, timeoutMs: options.full ? 25_000 : 20_000 },
  );
  return {
    items: Array.isArray(data.items) ? data.items : [],
    totalVehicles: typeof data.totalVehicles === "number" ? data.totalVehicles : 0,
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : new Date().toISOString(),
  };
}

export interface StationQuery {
  company: CompanyId;
  stationId?: string;
  stationName?: string;
}

/** 站点实时：到站预测 + 在车列表 */
export async function getStation(query: StationQuery, signal?: AbortSignal): Promise<StationQueryData> {
  if (!query.stationId && !query.stationName) {
    throw new ApiError("站点查询需要 stationId 或 stationName", { code: "BAD_REQUEST" });
  }
  const { data } = await request<StationQueryData>(
    "/station",
    { company: query.company, stationId: query.stationId, stationName: query.stationName },
    { signal },
  );
  return data;
}

/** 站点模糊搜索（同时返回线路名匹配），company=all 时聚合全部 live 源 */
export async function searchStations(
  query: string,
  company: CompanyId | "all" = "all",
  signal?: AbortSignal,
): Promise<SearchData> {
  const { data } = await request<SearchData>("/search", { q: query, company }, { signal });
  return {
    query: typeof data.query === "string" ? data.query : query,
    items: Array.isArray(data.items) ? data.items : [],
  };
}
