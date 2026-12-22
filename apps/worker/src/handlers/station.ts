/**
 * GET /api/station —— 站点实时到站。
 *
 * 两种入参：
 *   ?stationId=<源站 id>            直接到站预测（01/02 用 GUID；04/08 用 `lineCode#direction#seq`）
 *   ?stationName=<名称>             先 searchStations 取第一个匹配，再查该站点到站
 *
 * 能力差异（写 here 是为了后来者不用翻 HANDOFF）：
 * - 01：stationId + stationName 都支持
 * - 02：stationId + stationName（但没有 arrivals，到站预测为空）
 * - 05：只有 stationName（站点没有 id 体系/坐标）
 * - 04/08：stationSearch=false，只能从线路详情拿 stationId 字符串
 *
 * 没有 arrivals 能力时返回空 arrivals —— 能力缺失不是错误；没有 stationSearch 能力
 * 却只给了 stationName 时，回 501 UNSUPPORTED 并提示从线路详情进入。
 */

import { BadRequestError, NotFoundError, TTL } from "@hsbus/core";
import type {
  Arrival,
  BusAdapter,
  CompanyMeta,
  StationInfo,
  StationQueryData,
  Vehicle,
} from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { CACHE_KEYS } from "../cache.ts";
import type { RequestContext } from "../context.ts";
import { UnsupportedError } from "../errors.ts";
import { isRefresh, optionalParam, requireCompanyParam } from "../params.ts";
import type { RouteResult } from "../types.ts";

interface StationPayload {
  station: StationInfo;
  vehicles: Vehicle[];
  arrivals: Arrival[];
}

/**
 * 只有 stationId 时源站不返回站点名/坐标，只能构造一个占位 StationInfo。
 * point 置 0,0（无效坐标）而不是伪造坐标，前端应据 nativeId 隐藏地图定位。
 */
function placeholderStation(meta: CompanyMeta | BusAdapter["meta"], stationId: string, stationName?: string): StationInfo {
  return {
    id: `${meta.id}:${stationId}`,
    nativeId: stationId,
    name: stationName ?? stationId,
    point: { lng: 0, lat: 0 },
    seq: 0,
  };
}

async function resolveStationByName(
  rc: RequestContext,
  adapter: BusAdapter,
  stationName: string,
): Promise<StationInfo> {
  // 能力以适配器实例的 meta 为准
  if (!adapter.meta.supports.stationSearch || typeof adapter.searchStations !== "function") {
    throw new UnsupportedError(
      501,
      `「${adapter.meta.short}」不支持站点搜索，请从线路详情进入或改用 stationId`,
    );
  }
  const matches = await adapter.searchStations(stationName, rc.adapterContext());
  const station = matches[0];
  if (!station) {
    throw new NotFoundError("STATION_NOT_FOUND", `未找到站点「${stationName}」`);
  }
  return station;
}

async function loadStationArrivals(
  rc: RequestContext,
  meta: CompanyMeta,
  stationId: string | undefined,
  stationName: string | undefined,
): Promise<StationPayload> {
  const adapter = requireAdapter(rc, meta);

  const station = stationId
    ? placeholderStation(adapter.meta, stationId, stationName)
    : await resolveStationByName(rc, adapter, stationName!);

  const supportsArrivals = adapter.meta.supports.arrivals && typeof adapter.getStationArrivals === "function";
  if (!supportsArrivals) {
    // 能力缺失 → 空结果，不抛错
    return { station, vehicles: [], arrivals: [] };
  }

  const result = await adapter.getStationArrivals!(station.nativeId, rc.adapterContext());
  return { station, vehicles: result.vehicles, arrivals: result.arrivals };
}

export async function handleStation(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const meta = requireCompanyParam(params.get("company"));
  const stationId = optionalParam(params, "stationId");
  const stationName = optionalParam(params, "stationName");
  if (!stationId && !stationName) {
    throw new BadRequestError("MISSING_STATION", "需要 stationId 或 stationName 之一");
  }
  const force = isRefresh(params);

  const { value, cached } = await rc.memo(
    CACHE_KEYS.station(meta.id, stationId ?? stationName!),
    { ttlSeconds: TTL.arrivals, force },
    () => loadStationArrivals(rc, meta, stationId, stationName),
  );

  const data: StationQueryData = {
    company: meta.id,
    station: value.station,
    vehicles: value.vehicles,
    arrivals: value.arrivals,
    fetchedAt: new Date(rc.now()).toISOString(),
  };
  return { data, cached };
}
