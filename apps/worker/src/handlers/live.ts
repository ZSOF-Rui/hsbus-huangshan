/**
 * GET /api/live —— 首页「实时看板」的公司级车辆快照。
 *
 * 源站没有「一家公司全部车辆」接口，只能按线路扫：
 * - 01/02/04 各扫最多 12 条线路（两个方向），08 全扫 5 条；
 * - 05（站级、无 GPS）和 07（88 个方向，太重）不扫，直接返回 unsupportedReason；
 * - 每家公司结果缓存 20s，`refresh=1` 绕过缓存；
 * - 单线失败不拖垮整家，整家失败只影响该 item。
 */
import { UpstreamError } from "@hsbus/core";
import type { CompanyId, CompanyMeta, LineSummary, LiveCompanyItem, LiveData, Vehicle } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import type { RequestContext } from "../context.ts";
import { isRefresh, resolveCompanyScope } from "../params.ts";
import { mapError } from "../response.ts";
import type { RouteResult } from "../types.ts";

/** 每家公司首页扫描的线路上限（都扫，07 祁门方向多但也只扫 12 条物理线路） */
const SCAN_LIMIT: Partial<Record<CompanyId, number>> = {
  "01": 12,
  "02": 12,
  "04": 12,
  "05": 12,
  "07": 12,
  "08": 5,
};

const UNSUPPORTED: Partial<Record<CompanyId, string>> = {};

const LIVE_TTL_SECONDS = 20;
const COMPANY_BUDGET_MS = 9_000;
const CONCURRENCY = 6;

function uniqLines(lines: readonly LineSummary[]): Array<{ nativeId: string; directions: Set<0 | 1>; name: string }> {
  const map = new Map<string, { nativeId: string; directions: Set<0 | 1>; name: string }>();
  for (const line of lines) {
    const item = map.get(line.nativeId) ?? { nativeId: line.nativeId, directions: new Set<0 | 1>(), name: line.name };
    item.directions.add(line.direction);
    map.set(line.nativeId, item);
  }
  return [...map.values()];
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length) as R[];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

function timeout<T>(promise: Promise<T>, ms: number, label: string, company: CompanyId): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new UpstreamError({
          company,
          url: "internal://live",
          kind: "timeout",
          message: `${label} 超时（${ms}ms）`,
        }),
      );
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 05 休宁：源站只给「某站 N 辆车 + 车牌」（无车辆 GPS），但站点坐标已经离线地理编码补过，
 * 所以按「站点 → 车辆」合成实时车辆：车号 + 当前站（站序/坐标），和 01 看板一致。
 * 注意：05 的「车辆」其实只能定位到站点区间，不是精确 GPS。
 */
async function scanXiuning05(
  rc: RequestContext,
  meta: CompanyMeta,
  full: boolean,
  offset = 0,
  limitCount = SCAN_LIMIT["05"] ?? 12,
): Promise<LiveCompanyItem> {
  const adapter = requireAdapter(rc, meta);
  const lines = await adapter.listLines(rc.adapterContext());
  const all = uniqLines(lines);
  const picked = full ? all : all.slice(offset, offset + limitCount);
  const tasks: Array<{ line: { nativeId: string; name: string }; direction: 0 | 1 }> = [];
  for (const line of picked) {
    for (const direction of line.directions) tasks.push({ line: { nativeId: line.nativeId, name: line.name }, direction });
  }

  const settled = await mapLimit(tasks, 4, async (task) => {
    try {
      const detail = await adapter.getLine(task.line.nativeId, task.direction, rc.adapterContext());
      return { task, detail, error: undefined };
    } catch (error) {
      return { task, detail: null, error };
    }
  });

  const vehicles: Vehicle[] = [];
  const seen = new Set<string>();
  let firstError: unknown;
  for (const result of settled) {
    const detail = result.detail;
    if (!detail) {
      if (firstError === undefined) firstError = result.error;
      continue;
    }
    for (const station of detail.stations) {
      const extra = station.extra ?? {};
      const count = typeof extra.vehicleCount === "number" ? extra.vehicleCount : 0;
      if (count <= 0) continue;
      const plate = typeof extra.plate === "string" && extra.plate !== "" ? extra.plate : undefined;
      const hasCoord = station.point.lng > 0 && station.point.lat > 0;
      const key = `${detail.id}:${plate ?? station.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const vehicle: Vehicle = {
        id: `05:${plate ?? station.id}@${station.id}`,
        company: meta.id,
        lineId: detail.id,
        lineName: detail.name,
        point: hasCoord ? station.point : { lng: 0, lat: 0 },
        direction: result.task.direction,
        stopIndex: station.seq,
        currentStationName: station.name,
        capturedAt: detail.fetchedAt,
        extra: { noCoord: !hasCoord, stationVehicleCount: count },
      };
      if (plate !== undefined) vehicle.plate = plate;
      vehicles.push(vehicle);
    }
  }

  const item: LiveCompanyItem = {
    company: meta.id,
    short: meta.short,
    vehicles,
    linesScanned: picked.length,
    linesTotal: all.length,
    partial: offset + picked.length < all.length,
  };
  if (firstError !== undefined && vehicles.length === 0) item.error = mapError(firstError).error;
  return item;
}

async function scanCompany(
  rc: RequestContext,
  meta: CompanyMeta,
  full: boolean,
  offset = 0,
  limitCount = SCAN_LIMIT[meta.id] ?? 12,
): Promise<LiveCompanyItem> {
  const unsupportedReason = UNSUPPORTED[meta.id];
  if (unsupportedReason !== undefined) {
    return {
      company: meta.id,
      short: meta.short,
      vehicles: [],
      linesScanned: 0,
      linesTotal: 0,
      partial: false,
      unsupportedReason,
    };
  }

  const adapter = requireAdapter(rc, meta);
  const lines = await adapter.listLines(rc.adapterContext());
  const all = uniqLines(lines);
  const picked = full ? all : all.slice(offset, offset + limitCount);
  const tasks: Array<{ line: { nativeId: string; name: string }; direction: 0 | 1 }> = [];
  for (const line of picked) {
    for (const direction of line.directions) tasks.push({ line: { nativeId: line.nativeId, name: line.name }, direction });
  }

  const settled = await mapLimit(tasks, CONCURRENCY, async (task) => {
    try {
      const vehicles = await adapter.getVehicles(task.line.nativeId, task.direction, rc.adapterContext());
      return { task, vehicles, error: undefined };
    } catch (error) {
      return { task, vehicles: [] as Vehicle[], error };
    }
  });

  const seen = new Set<string>();
  const vehicles: Vehicle[] = [];
  let firstError: unknown;
  for (const result of settled) {
    if (result.error !== undefined && firstError === undefined) firstError = result.error;
    for (const vehicle of result.vehicles) {
      const key = `${vehicle.lineId ?? result.task.line.nativeId}:${vehicle.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (vehicle.lineName === undefined) vehicle.lineName = result.task.line.name;
      vehicles.push(vehicle);
    }
  }

  const item: LiveCompanyItem = {
    company: meta.id,
    short: meta.short,
    vehicles,
    linesScanned: picked.length,
    linesTotal: all.length,
    partial: offset + picked.length < all.length,
  };
  if (firstError !== undefined && vehicles.length === 0) {
    item.error = mapError(firstError).error;
  }
  return item;
}

export async function handleLive(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const scope = resolveCompanyScope(params.get("company"), rc.disabledCompanies);
  const force = isRefresh(params);
  // full=1：扫全部线路（线路总览「每线在途几辆」用），缓存更久、预算更大
  const full = params.get("full") === "1";
  const offset = Math.max(0, Number.parseInt(params.get("offset") ?? "0", 10) || 0);
  const limitParam = Number.parseInt(params.get("limit") ?? "", 10);
  const limitCount = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 50) : undefined;

  const items: LiveCompanyItem[] = await Promise.all(
    scope.companies.map(async (meta): Promise<LiveCompanyItem> => {
      const pageLimit = limitCount ?? SCAN_LIMIT[meta.id] ?? 12;
      const cacheKey = `live:${meta.id}:${full ? "full" : `p${offset}-${pageLimit}`}`;
      try {
        const { value } = await rc.memo(
          cacheKey,
          { ttlSeconds: full ? 60 : LIVE_TTL_SECONDS, force },
          () =>
            timeout(
              meta.id === "05" ? scanXiuning05(rc, meta, full, offset, pageLimit) : scanCompany(rc, meta, full, offset, pageLimit),
              full ? 11_000 : COMPANY_BUDGET_MS,
              `「${meta.short}」实时扫描`,
              meta.id,
            ),
        );
        return value;
      } catch (error: unknown) {
        return {
          company: meta.id,
          short: meta.short,
          vehicles: [],
          linesScanned: 0,
          linesTotal: 0,
          partial: false,
          error: mapError(error).error,
        };
      }
    }),
  );

  const data: LiveData = {
    items,
    totalVehicles: items.reduce((total, item) => total + item.vehicles.length, 0),
    updatedAt: new Date(rc.now()).toISOString(),
  };
  const anyOk = items.some((item) => item.error === undefined);
  return { data, ...(anyOk ? {} : { cacheControl: "no-store" }) };
}
