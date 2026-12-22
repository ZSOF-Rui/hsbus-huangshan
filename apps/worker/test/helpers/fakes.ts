/**
 * 测试辅助：假 adapter / 假 registry / 构造请求与断言工具。
 *
 * 全部离线：假 adapter 返回固定数据或抛 UpstreamError，绝不发真实网络请求。
 * 每个假 adapter 自带 `calls` 计数，用来验证缓存命中（第二次请求不应再回源）。
 */

import assert from "node:assert/strict";
import { UpstreamError, getCompanyMeta } from "@hsbus/core";
import type {
  AdapterContext,
  AdapterRegistry,
  ApiErr,
  ApiResponse,
  Arrival,
  BusAdapter,
  CompanyId,
  CompanyMeta,
  Direction,
  LineDetail,
  LineSummary,
  SourceCapabilities,
  StationInfo,
  Vehicle,
} from "@hsbus/core";
import { createApp } from "../../src/app.ts";
import type { AppDeps, AppHandler, AppEnv } from "../../src/app.ts";
import type { LogFn } from "../../src/response.ts";
import type { TtlCache } from "@hsbus/core";

/** 固定时钟：2026-10-21T00:00:00.000Z，保证 meta.fetchedAt 可断言 */
export const FIXED_NOW = Date.UTC(2026, 9, 21, 0, 0, 0);
export const FIXED_ISO = "2026-10-21T00:00:00.000Z";

export function companyMeta(company: CompanyId): CompanyMeta {
  const meta = getCompanyMeta(company);
  assert.ok(meta, `COMPANIES 里缺少公司 ${company}`);
  return meta;
}

export function makeLine(company: CompanyId, overrides: Partial<LineSummary> = {}): LineSummary {
  const nativeId = overrides.nativeId ?? "1001";
  const direction: Direction = overrides.direction ?? 0;
  return {
    id: `${company}:${nativeId}:${direction}`,
    company,
    nativeId,
    code: nativeId,
    name: "1路",
    direction,
    startStation: "火车站",
    endStation: "汽车站",
    firstTime: "06:00",
    lastTime: "19:00",
    realtime: true,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

export function makeStation(company: CompanyId, overrides: Partial<StationInfo> = {}): StationInfo {
  const nativeId = overrides.nativeId ?? "S1";
  return {
    id: `${company}:${nativeId}`,
    nativeId,
    name: "火车站",
    point: { lng: 118.3, lat: 29.7 },
    seq: 1,
    ...overrides,
  };
}

export function makeVehicle(company: CompanyId, overrides: Partial<Vehicle> = {}): Vehicle {
  const direction: Direction = overrides.direction ?? 0;
  return {
    id: "V1",
    company,
    lineId: "1001",
    lineName: "1路",
    plate: "皖J00001",
    point: { lng: 118.3, lat: 29.7 },
    direction,
    stopIndex: 3,
    capturedAt: FIXED_ISO,
    ...overrides,
  };
}

export function makeArrival(company: CompanyId, overrides: Partial<Arrival> = {}): Arrival {
  return {
    company,
    lineName: "1路",
    stationName: "火车站",
    etaSeconds: 180,
    etaText: "3 分钟后到站",
    capturedAt: FIXED_ISO,
    ...overrides,
  };
}

export function makeLineDetail(company: CompanyId, overrides: Partial<LineDetail> = {}): LineDetail {
  const base = makeLine(company, overrides);
  return {
    ...base,
    stations: [makeStation(company), makeStation(company, { nativeId: "S2", name: "汽车站", seq: 2 })],
    polyline: [
      { lng: 118.3, lat: 29.7 },
      { lng: 118.31, lat: 29.71 },
    ],
    fetchedAt: FIXED_ISO,
    ...overrides,
  };
}

/** 构造带敏感 query/body 的上游错误，用来验证「不泄露」断言 */
export function upstreamError(
  company: CompanyId,
  kind: "network" | "timeout" | "http" | "parse" | "schema" = "network",
  status?: number,
): UpstreamError {
  const secretUrl = `http://upstream.invalid/${company}/api?token=secret-token`;
  if (kind === "http") {
    return new UpstreamError({
      company,
      url: secretUrl,
      kind,
      status,
      message: `源站返回 HTTP ${status ?? 500}`,
      bodySnippet: "SECRET_BODY_SHOULD_NOT_LEAK",
    });
  }
  return new UpstreamError({
    company,
    url: secretUrl,
    kind,
    message: kind === "timeout" ? "源站请求超时" : "源站网络请求失败",
  });
}

export interface CallCounts {
  listLines: number;
  getLine: number;
  getVehicles: number;
  searchStations: number;
  getStationArrivals: number;
}

export interface FakeAdapterOptions {
  company: CompanyId;
  /** 覆盖公司元数据（能力开关等） */
  meta?: Partial<Omit<CompanyMeta, "supports">> & { supports?: Partial<SourceCapabilities> };
  lines?: LineSummary[];
  lineDetail?: LineDetail;
  vehicles?: Vehicle[];
  stations?: StationInfo[];
  arrivals?: Arrival[];
  /** 抛错或返回挂起 promise，用于验证 502/504 */
  listLines?: (ctx: AdapterContext) => Promise<LineSummary[]>;
  getLine?: (nativeId: string, direction: Direction, ctx: AdapterContext) => Promise<LineDetail>;
  getVehicles?: (nativeId: string, direction: Direction, ctx: AdapterContext) => Promise<Vehicle[]>;
  searchStations?: (query: string, ctx: AdapterContext) => Promise<StationInfo[]>;
  getStationArrivals?: (
    stationNativeId: string,
    ctx: AdapterContext,
  ) => Promise<{ vehicles: Vehicle[]; arrivals: Arrival[] }>;
  /** 不实现某个可选能力方法（模拟适配器缺方法） */
  omit?: Array<"searchStations" | "getStationArrivals">;
}

export interface FakeAdapter extends BusAdapter {
  readonly calls: CallCounts;
}

export function createFakeAdapter(options: FakeAdapterOptions): FakeAdapter {
  const base = companyMeta(options.company);
  const meta: CompanyMeta = {
    ...base,
    ...options.meta,
    supports: { ...base.supports, ...(options.meta?.supports ?? {}) },
  };
  const calls: CallCounts = { listLines: 0, getLine: 0, getVehicles: 0, searchStations: 0, getStationArrivals: 0 };

  const defaultLines = [
    makeLine(options.company, { nativeId: "1001", name: "1路", direction: 0 }),
    makeLine(options.company, { nativeId: "1001", name: "1路", direction: 1 }),
    makeLine(options.company, { nativeId: "1002", name: "2路", direction: 0 }),
  ];
  const stations = options.stations ?? [makeStation(options.company)];
  const arrivals = options.arrivals ?? [makeArrival(options.company)];
  const vehicles = options.vehicles ?? [makeVehicle(options.company)];

  const required: Pick<BusAdapter, "company" | "meta" | "listLines" | "getLine" | "getVehicles"> = {
    company: options.company,
    meta,
    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      calls.listLines += 1;
      if (options.listLines) return options.listLines(ctx);
      return options.lines ?? defaultLines;
    },
    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      calls.getLine += 1;
      if (options.getLine) return options.getLine(nativeId, direction, ctx);
      return options.lineDetail ?? makeLineDetail(options.company, { nativeId, direction });
    },
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      calls.getVehicles += 1;
      if (options.getVehicles) return options.getVehicles(nativeId, direction, ctx);
      return (options.vehicles ?? vehicles).map((vehicle) => ({ ...vehicle, direction }));
    },
  };

  const optional: Partial<Pick<BusAdapter, "searchStations" | "getStationArrivals">> = {};
  if (!options.omit?.includes("searchStations")) {
    optional.searchStations = async (query: string, ctx: AdapterContext): Promise<StationInfo[]> => {
      calls.searchStations += 1;
      if (options.searchStations) return options.searchStations(query, ctx);
      return stations.filter((station) => station.name.includes(query));
    };
  }
  if (!options.omit?.includes("getStationArrivals")) {
    optional.getStationArrivals = async (
      stationNativeId: string,
      ctx: AdapterContext,
    ): Promise<{ vehicles: Vehicle[]; arrivals: Arrival[] }> => {
      calls.getStationArrivals += 1;
      if (options.getStationArrivals) return options.getStationArrivals(stationNativeId, ctx);
      return { vehicles: options.vehicles ?? [makeVehicle(options.company)], arrivals };
    };
  }

  return { ...required, ...optional, calls };
}

export function fakeRegistry(adapters: readonly BusAdapter[]): AdapterRegistry {
  return new Map<CompanyId, BusAdapter>(adapters.map((adapter) => [adapter.company, adapter]));
}

/** live 源的默认假 adapter（顺序与 COMPANY_ORDER 一致：01/02/04/05/07/08） */
export function allLiveFakeAdapters(
  overrides: Partial<Record<CompanyId, Partial<FakeAdapterOptions>>> = {},
): FakeAdapter[] {
  const ids: CompanyId[] = ["01", "02", "04", "05", "07", "08", "09"];
  return ids.map((company) => createFakeAdapter({ company, ...(overrides[company] ?? {}) }));
}

export interface MakeAppOptions {
  adapters: readonly BusAdapter[];
  env?: AppEnv;
  now?: () => number;
  logger?: LogFn;
  timeoutMs?: number;
  probeTimeoutMs?: number;
  cache?: TtlCache;
  /** 覆盖版本号（默认 env.API_VERSION / "0.1.0"） */
  version?: string;
}

/** 构造被测 app：默认固定时钟 + 静默日志，保证测试输出干净 */
export function makeApp(options: MakeAppOptions): AppHandler {
  const deps: AppDeps = {
    registry: fakeRegistry(options.adapters),
    now: options.now ?? (() => FIXED_NOW),
    logger: options.logger ?? (() => {}),
  };
  if (options.env !== undefined) deps.env = options.env;
  if (options.version !== undefined) deps.version = options.version;
  if (options.timeoutMs !== undefined) deps.timeoutMs = options.timeoutMs;
  if (options.probeTimeoutMs !== undefined) deps.probeTimeoutMs = options.probeTimeoutMs;
  if (options.cache !== undefined) deps.cache = options.cache;
  return createApp(deps);
}

export const GATEWAY_ORIGIN = "http://gateway.test";

export interface CallResult<T> {
  response: Response;
  body: ApiResponse<T>;
}

export async function call<T>(
  app: AppHandler,
  path: string,
  init?: RequestInit,
): Promise<CallResult<T>> {
  const response = await app(new Request(`${GATEWAY_ORIGIN}${path}`, init));
  const body = (await response.json()) as ApiResponse<T>;
  return { response, body };
}

/** 断言 ok:true 并取 data；失败时把完整 body 打进断言消息 */
export function okData<T>(body: ApiResponse<T>): T {
  assert.equal(body.ok, true, `期望 ok:true，实际：${JSON.stringify(body)}`);
  if (!body.ok) throw new Error("unreachable");
  return body.data;
}

/** 断言 ok:false 并取 error */
export function errorOf(body: ApiResponse<unknown>): ApiErr["error"] {
  assert.equal(body.ok, false, `期望 ok:false，实际：${JSON.stringify(body)}`);
  if (body.ok) throw new Error("unreachable");
  return body.error;
}

/** meta 基础断言：ISO 时间 + 非负耗时 */
export function assertMetaShape(meta: { fetchedAt: string; durationMs: number }): void {
  assert.equal(typeof meta.fetchedAt, "string");
  assert.equal(Number.isNaN(Date.parse(meta.fetchedAt)), false, `fetchedAt 不是合法 ISO：${meta.fetchedAt}`);
  assert.equal(typeof meta.durationMs, "number");
  assert.ok(meta.durationMs >= 0, "durationMs 不应为负");
}
