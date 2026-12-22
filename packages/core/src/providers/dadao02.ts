/**
 * 02 徽安行（大道掌上公交）。
 *
 * 接口事实（probe3/probe4 实测）：
 * - 免登录：GET `/bus/index/getToken` → `{code:200,data:{token}}`，后续请求头 `token: <值>`
 * - 线路：`/bus/line/get/areaCode?areaCode=341004` → data[].line + data[].info[]
 *   注意 info[].direction 是 1/2（1→上行 0，2→下行 1），每个 info 一条 summary
 * - 详情：`/bus/line/get/details?areaCode=&lineId=&direction=<1|2>`，
 *   **必须带 direction 且用 1/2**（缺 direction → HTTP 400，见 fixture 02/11）
 * - 实时：`/bus/line/get/lineCars?areaCode=&lineCode=&direction=<1|2>`，
 *   **lineCode 是业务码（8001）不是 lineId（137）**，用错 → HTTP 400（fixture 02/12）
 * - 站点模糊：`/bus/station/get/siteNameLike?areaCode=&siteName=`
 *
 * 坐标系：站点同时给 GCJ-02(longitude/latitude) 与 BD-09(bdlog/bdlat)，取前者直接用。
 */

import { isoTime, joinUrl } from "../adapter.ts";
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { TTL } from "../cache.ts";
import { getCompanyMeta } from "../companies.ts";
import { NotFoundError, UpstreamError } from "../errors.ts";
import type { FetchLike } from "../fetch-types.ts";
import { getJson } from "../http.ts";
import type {
  CompanyId,
  Direction,
  LineDetail,
  LineSummary,
  StationInfo,
  Vehicle,
} from "../types.ts";
import {
  asRecord,
  coordStation,
  expectArray,
  lineGlobalId,
  memoize,
  pickNumber,
  pickPoint,
  pickString,
  tolerantVehicle,
  withFetch,
} from "./common.ts";

const AREA_CODE = "341004";

const TOKEN_PATH = "/bus/index/getToken";
const AREA_LINES_PATH = "/bus/line/get/areaCode";
const DETAILS_PATH = "/bus/line/get/details";
const LINE_CARS_PATH = "/bus/line/get/lineCars";
const STATION_LIKE_PATH = "/bus/station/get/siteNameLike";

const TOKEN_CACHE_KEY = "02:token";
const RESULT_LIMIT = 30;

// 02 给 GCJ-02；bdlat/bdlog 是百度坐标，忽略（HANDOFF 11.2 / coord.ts 注释）
const LNG_KEYS = ["longitude", "Lng", "lng", "Longitude", "lon"] as const;
const LAT_KEYS = ["latitude", "Lat", "lat", "Latitude"] as const;

interface DadaoBox<T> {
  code?: number;
  message?: string;
  isSuccess?: boolean;
  data?: T;
}

interface RawLine {
  id?: string;
  lineCode?: string;
  lineName?: string;
  lineLength?: string;
  upLinkStartTime?: string | null;
  upLinkEndTime?: string | null;
  downLinkStartTime?: string | null;
  downLinkEndTime?: string | null;
}

interface RawLineInfo {
  lineId?: string;
  lineName?: string;
  lineCode?: string;
  lineStart?: string;
  lineEnd?: string;
  lineSecond?: string;
  direction?: number;
  sortNum?: number;
  upLinkStartTime?: string | null;
  upLinkEndTime?: string | null;
  downLinkStartTime?: string | null;
  downLinkEndTime?: string | null;
}

interface RawAreaLine {
  line?: RawLine;
  info?: RawLineInfo[];
}

interface RawStation {
  id?: string;
  siteName?: string;
  longitude?: number;
  latitude?: number;
  sitenum?: number;
  lineCode?: string;
  lineId?: string;
  lineName?: string;
  direction?: number;
}

interface RawDetails {
  busLine?: RawLine;
  busStations?: RawStation[];
}

/** 1/2 → 0/1；其它值按 fallback（不猜方向） */
function infoDirection(value: unknown, fallback: Direction = 0): Direction {
  if (value === 1 || value === "1") return 0; // 源站 1 = 上行
  if (value === 2 || value === "2") return 1; // 源站 2 = 下行
  return fallback;
}

function nullableString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function withQuery(url: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params).toString();
  return search === "" ? url : `${url}?${search}`;
}

function createDadao02Adapter(config: AdapterConfig): BusAdapter {
  const company: CompanyId = config.company;
  const baseUrl = config.baseUrl;
  const fetchImpl: FetchLike | undefined = config.fetchImpl;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);

  async function fetchToken(ctx: AdapterContext): Promise<string> {
    const url = joinUrl(baseUrl, TOKEN_PATH);
    const box = await getJson<DadaoBox<{ token?: string }>>(ctx, company, url);
    const token = box.data?.token;
    if (typeof token !== "string" || token === "") {
      throw new UpstreamError({
        company,
        url,
        kind: "schema",
        message: `getToken 响应异常：code=${String(box.code)}`,
      });
    }
    return token;
  }

  /** 带 token 请求；HTTP 401 时清 token 重取一次（02 的 token 有 300s 缓存，过期即 401） */
  async function requestAuthorized<T>(
    ctx: AdapterContext,
    path: string,
    params: Record<string, string>,
  ): Promise<{ value: T; url: string }> {
    const urlWithoutQuery = joinUrl(baseUrl, path);
    let lastUrl = urlWithoutQuery;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await memoize<string>(ctx.cache, 
        TOKEN_CACHE_KEY,
        { ttlSeconds: TTL.stationSearch, ...(attempt > 0 ? { force: true } : {}) },
        () => fetchToken(ctx),
      );
      const url = withQuery(urlWithoutQuery, params);
      lastUrl = url;
      try {
        const box = await getJson<DadaoBox<T>>(ctx, company, url, { headers: { token } });
        if (box.code === 200 || box.isSuccess === true || box.code === 0) {
          return { value: box.data as T, url };
        }
        throw new UpstreamError({
          company,
          url,
          kind: "schema",
          message: `源站业务错误 code=${String(box.code)}${box.message ? `（${box.message}）` : ""}`,
        });
      } catch (cause) {
        if (attempt === 0 && cause instanceof UpstreamError && cause.status === 401) {
          await ctx.cache.delete(TOKEN_CACHE_KEY);
          continue;
        }
        throw cause;
      }
    }
    throw new UpstreamError({ company, url: lastUrl, kind: "network", message: "token 重试后仍无法访问源站" });
  }

  /** 线路表原始数据（带缓存的 data[]），listLines / getVehicles 共用 */
  async function loadAreaLines(ctx: AdapterContext): Promise<RawAreaLine[]> {
    return memoize<RawAreaLine[]>(ctx.cache, "02:lines", { ttlSeconds: TTL.lines }, async () => {
      const { value, url } = await requestAuthorized<unknown>(ctx, AREA_LINES_PATH, { areaCode: AREA_CODE });
      return expectArray<unknown>(company, url, value) as RawAreaLine[];
    });
  }

  function buildSummary(item: RawAreaLine, info: RawLineInfo): LineSummary | null {
    const line = item.line ?? {};
    const nativeId = pickString(info as unknown as Record<string, unknown>, ["lineId"]) ??
      pickString(line as unknown as Record<string, unknown>, ["id"]);
    const name =
      pickString(info as unknown as Record<string, unknown>, ["lineName"]) ??
      pickString(line as unknown as Record<string, unknown>, ["lineName"]);
    if (!nativeId || !name) return null;

    const direction = infoDirection(info.direction, 0);
    // 方向 0 用上行时间；方向 1 用下行时间（02 的 downLink* 常为 null，null 就不填，不编造）
    const firstTime =
      direction === 0
        ? nullableString(info.upLinkStartTime) ?? nullableString(line.upLinkStartTime)
        : nullableString(info.downLinkStartTime) ?? nullableString(line.downLinkStartTime);
    const lastTime =
      direction === 0
        ? nullableString(info.upLinkEndTime) ?? nullableString(line.upLinkEndTime)
        : nullableString(info.downLinkEndTime) ?? nullableString(line.downLinkEndTime);

    const summary: LineSummary = {
      id: lineGlobalId(company, nativeId, direction),
      company,
      nativeId,
      direction,
      name,
      realtime: true,
      extra: { sourceDirection: info.direction },
    };
    const code = pickString(info as unknown as Record<string, unknown>, ["lineCode"]) ??
      pickString(line as unknown as Record<string, unknown>, ["lineCode"]);
    if (code !== undefined) summary.code = code;
    const startStation = nullableString(info.lineStart);
    const endStation = nullableString(info.lineEnd);
    if (startStation !== undefined) summary.startStation = startStation;
    if (endStation !== undefined) summary.endStation = endStation;
    if (firstTime !== undefined) summary.firstTime = firstTime;
    if (lastTime !== undefined) summary.lastTime = lastTime;
    return summary;
  }

  async function findLineCode(ctx: AdapterContext, nativeId: string): Promise<{ code: string; name?: string }> {
    const items = await loadAreaLines(ctx);
    for (const item of items) {
      const line = item.line ?? {};
      const id = pickString(line as unknown as Record<string, unknown>, ["id"]);
      if (id !== nativeId) continue;
      const code = pickString(line as unknown as Record<string, unknown>, ["lineCode"]) ??
        pickString((item.info?.[0] ?? {}) as unknown as Record<string, unknown>, ["lineCode"]);
      if (code !== undefined) {
        const name = pickString(line as unknown as Record<string, unknown>, ["lineName"]);
        return name === undefined ? { code } : { code, name };
      }
    }
    throw new NotFoundError("LINE_NOT_FOUND", `02 未找到线路 nativeId=${nativeId}`);
  }

  return {
    company,
    meta,

    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const c = withFetch(ctx, fetchImpl);
      const items = await loadAreaLines(c);
      const summaries: LineSummary[] = [];
      for (const item of items) {
        const infos = Array.isArray(item.info) ? item.info : [];
        if (infos.length === 0) {
          // 容错：万一只给了 line 没给 info，按上行出一条（不丢线路）
          const summary = buildSummary(item, {});
          if (summary) summaries.push(summary);
          continue;
        }
        for (const info of infos) {
          const summary = buildSummary(item, info);
          if (summary) summaries.push(summary);
        }
      }
      return summaries;
    },

    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const c = withFetch(ctx, fetchImpl);
      const cached = await memoize<{ raw: RawDetails; fetchedAt: string }>(c.cache, 
        `02:line:${nativeId}:${direction}`,
        { ttlSeconds: TTL.lineDetail },
        async () => {
          // 源站方向编码是 1/2：上行=1、下行=2（缺 direction 直接 400）
          const { value, url } = await requestAuthorized<unknown>(c, DETAILS_PATH, {
            areaCode: AREA_CODE,
            lineId: nativeId,
            direction: String(direction + 1),
          });
          const raw = asRecord(value);
          if (!raw) {
            throw new UpstreamError({
              company,
              url,
              kind: "schema",
              message: "details 响应结构不符：data 不是对象",
            });
          }
          return { raw: raw as RawDetails, fetchedAt: isoTime(c.now()) };
        },
      );

      const raw = cached.raw;
      const line = raw.busLine ?? {};
      const rawStations = Array.isArray(raw.busStations) ? [...raw.busStations] : [];
      rawStations.sort((a, b) => (a.sitenum ?? 0) - (b.sitenum ?? 0));
      const stations: StationInfo[] = [];
      for (const item of rawStations) {
        const id = pickString(item as unknown as Record<string, unknown>, ["id"]) ?? `seq:${item.sitenum ?? stations.length + 1}`;
        const name = pickString(item as unknown as Record<string, unknown>, ["siteName"]) ?? "";
        const seq = item.sitenum ?? stations.length + 1;
        const point = pickPoint(item as unknown as Record<string, unknown>, LNG_KEYS, LAT_KEYS);
        if (!point) continue; // 02 站点都有坐标；缺坐标的脏数据丢弃（不编造 0,0）
        stations.push(coordStation(company, id, name, seq, point));
      }

      const name = pickString(line as unknown as Record<string, unknown>, ["lineName"]) ?? `线路 ${nativeId}`;
      const firstTime = direction === 0
        ? nullableString(line.upLinkStartTime)
        : nullableString(line.downLinkStartTime);
      const lastTime = direction === 0
        ? nullableString(line.upLinkEndTime)
        : nullableString(line.downLinkEndTime);
      const summary: LineSummary = {
        id: lineGlobalId(company, nativeId, direction),
        company,
        nativeId,
        direction,
        name,
        realtime: true,
      };
      const code = pickString(line as unknown as Record<string, unknown>, ["lineCode"]);
      if (code !== undefined) summary.code = code;
      const first = stations[0];
      const last = stations[stations.length - 1];
      if (first) summary.startStation = first.name;
      if (last) summary.endStation = last.name;
      if (firstTime !== undefined) summary.firstTime = firstTime;
      if (lastTime !== undefined) summary.lastTime = lastTime;

      return {
        ...summary,
        // 02 详情接口不返回轨迹折线，不要编造（HANDOFF 11.2 只给了站点）
        polyline: [],
        stations,
        fetchedAt: cached.fetchedAt,
      };
    },

    /** 实时车辆：lineCars 要 lineCode（业务码），这里先用缓存的线路表反查 */
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      const c = withFetch(ctx, fetchImpl);
      return memoize<Vehicle[]>(c.cache, 
        `02:vehicles:${nativeId}:${direction}`,
        { ttlSeconds: TTL.vehicles },
        async () => {
          const resolved = await findLineCode(c, nativeId);
          const { value, url } = await requestAuthorized<unknown>(c, LINE_CARS_PATH, {
            areaCode: AREA_CODE,
            lineCode: resolved.code,
            direction: String(direction + 1),
          });
          const list = expectArray<unknown>(company, url, value);
          const capturedAt = isoTime(c.now());
          const lineId = lineGlobalId(company, nativeId, direction);
          const vehicles: Vehicle[] = [];
          for (const item of list) {
            const raw = asRecord(item);
            if (!raw) continue;
            // 02 的 lineCars 字段名与语义「反着写」：gpslat 实际是经度、gpslon 实际是纬度
            // （实测 2026-10-21：gpslat=118.3199 / gpslon=29.8364，正好是黄山一带的 lng/lat）。
            // 直接用 pickPoint 会把 gpslon(29.8) 当经度、gpslat(118.3) 当纬度 → 坐标非法，
            // 车辆被丢弃，表现就是「02 实时车辆永远 0 辆」。
            const gpsLng = pickNumber(raw, ["gpslat"]);
            const gpsLat = pickNumber(raw, ["gpslon"]);
            const point =
              gpsLng !== undefined && gpsLat !== undefined
                ? { lng: gpsLng, lat: gpsLat }
                : pickPoint(raw, LNG_KEYS, LAT_KEYS);
            let vehicle = tolerantVehicle({
              company,
              raw,
              point,
              direction,
              lineId,
              ...(resolved.name !== undefined ? { lineName: resolved.name } : {}),
              capturedAt,
            });
            if (!vehicle) continue;
            // 02 没有车牌字段：bugtag 是自编号（如 hz008），vehicleid 是内部车号，sno 是站序
            const bugtag = pickString(raw, ["bugtag"]);
            const vehicleId = pickString(raw, ["vehicleid"]);
            const sno = pickNumber(raw, ["sno"]);
            if (vehicleId !== undefined) vehicle.id = vehicleId;
            if (bugtag !== undefined) vehicle.plate = bugtag;
            if (sno !== undefined) vehicle.stopIndex = Math.trunc(sno);
            vehicle.extra = {
              ...(vehicle.extra ?? {}),
              biztype: pickNumber(raw, ["biztype"]),
              iostatus: pickNumber(raw, ["iostatus"]),
              sourceTime: pickNumber(raw, ["time"]),
            };
            vehicles.push(vehicle);
          }
          return vehicles;
        },
      );
    },

    /** 站点名模糊搜索（02 支持站点搜索；到站预测能力位为 false，不实现 getStationArrivals） */
    async searchStations(query: string, ctx: AdapterContext): Promise<StationInfo[]> {
      const c = withFetch(ctx, fetchImpl);
      const keyword = query.trim();
      if (keyword === "") return [];
      const rawList = await memoize<RawStation[]>(c.cache, 
        `02:stationlike:${keyword}`,
        { ttlSeconds: TTL.stationSearch },
        async () => {
          const { value, url } = await requestAuthorized<unknown>(c, STATION_LIKE_PATH, {
            areaCode: AREA_CODE,
            siteName: keyword,
          });
          return expectArray<unknown>(company, url, value) as RawStation[];
        },
      );
      const stations: StationInfo[] = [];
      const seenNames = new Set<string>();
      for (const item of rawList) {
        const raw = item as unknown as Record<string, unknown>;
        const name = pickString(raw, ["siteName"]) ?? "";
        if (name === "" || seenNames.has(name)) continue;
        seenNames.add(name);
        const nativeId = pickString(raw, ["id"]) ?? name;
        const point = pickPoint(raw, LNG_KEYS, LAT_KEYS);
        if (!point) continue;
        // 站点序（sitenum）是「在线路中的序」，搜索结果里没有统一站序，填 1 并注释（不伪造）
        const seq = pickNumber(raw, ["sitenum"]) ?? 1;
        stations.push(coordStation(company, nativeId, name, Math.trunc(seq), point));
        if (stations.length >= RESULT_LIMIT) break;
      }
      return stations;
    },
  };
}

export { createDadao02Adapter };
