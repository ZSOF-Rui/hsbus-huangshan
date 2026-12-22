/**
 * 07 祁门 —— 国朗/畅行触摸屏（Interact/TouchScreen）。
 *
 * 2026-10-21 复测：域名 wx.qmxgj.com 复活（公网 A 114.104.161.88，端口 280），
 * 无需登录；本机直连 DNS 会被污染，线上走系统代理，Worker 侧取决于出口能否直连。
 *
 * 接口（实测，见 fixtures/07/）：
 * - POST `TouchScreen/GetLineInfoByLine`：form `lineName=&domainId=false&factoryType=&factoryTypeSort=`
 *   （lineName 留空=全量；有值=模糊过滤）→ 数组，**88 条 = 44 条线路 × Direction 1/2**
 * - GET  `TouchScreen/GetLineStationGpsData?lineid=<LineId>&direction=<1|2>&domainId=false`
 *   → `{lineGpsList: "<字符串形式的 JS 数组>", lineStationInfos: [...]}`
 *   lineGpsList 必须二次 JSON.parse（页面里是 eval('('+data.lineGpsList+')')）。
 *   这是 07 唯一的实时数据来源；`GetLinePlanInfos`/`mapindex` 在本部署 404，故 arrivals=false。
 * - POST `TouchScreen/GetStationName`：form `stationName=<关键词>&domainId=false` → 站名数组（联想）
 *
 * 方向：源站 Direction 1 = 上行、2 = 下行 → 本项目 0/1（types.ts 约定）。
 * 站点无坐标：lineStationInfos 的 Longitude/Latitude 全 0 → `{lng:0,lat:0}` + extra.noCoord。
 *
 * 坐标系假设（重要，白天实测校准）：
 * 车辆 Longitude/Latitude 是 **WGS-84 GPS 原始坐标**，不是 GCJ-02。
 * 证据：用「客运中心」车辆坐标 117.679555,29.86405 与 OSM 客运中心 117.6802251,29.8640605
 * 比对，原始坐标差 ~65m（GPS/OSM 正常量级）；若当 GCJ-02 直接上图会偏出 ~600m。
 * 所以这里统一 `wgs84ToGcj02` 转换，并把原始坐标保留在 `extra.rawPoint` 方便日后复核。
 * 若白天发现源站其实给的是 GCJ-02，只需去掉这一处转换（其余字段映射不受影响）。
 */

import { isoTime, joinUrl } from "../adapter.ts";
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { TTL } from "../cache.ts";
import { getCompanyMeta } from "../companies.ts";
import { wgs84ToGcj02 } from "../coord.ts";
import { UpstreamError } from "../errors.ts";
import type { FetchLike } from "../fetch-types.ts";
import { getJson, postForm } from "../http.ts";
import type {
  CompanyId,
  Direction,
  GeoPoint,
  LineDetail,
  LineSummary,
  StationInfo,
  Vehicle,
} from "../types.ts";
import {
  asRecord,
  lineGlobalId,
  memoize,
  noCoordStation,
  pickNumber,
  pickPoint,
  pickString,
  withFetch,
} from "./common.ts";
import { loadStationCoords, withStationCoords } from "./station-coords.ts";
import { lineEnds07, stationCoords07 } from "./data/dump-07.ts";
import { polyline07 } from "./data/polyline-07.ts";

/** 07 的站点坐标/线路起终点表（由 scripts/build-data-from-dump.ts 从 dump 生成） */
const STATION_COORDS_07 = loadStationCoords(stationCoords07);

const LINE_LIST_PATH = "TouchScreen/GetLineInfoByLine";
const GPS_PATH = "TouchScreen/GetLineStationGpsData";
const STATION_NAME_PATH = "TouchScreen/GetStationName";

const LINES_CACHE_KEY = "07:lines";
const STATION_SEARCH_LIMIT = 30;

// 车辆坐标是 WGS-84（GPS 原始）——见文件头「坐标系假设」
const WGS_LNG_KEYS = ["Longitude", "Lng", "lng", "lon", "Lon"] as const;
const WGS_LAT_KEYS = ["Latitude", "Lat", "lat"] as const;

interface RawLineRecord {
  LineId?: string;
  /** 业务线路号，如 "1" */
  Name?: string;
  /** 展示名，如 "1路" */
  AliasName?: string;
  /** 源站方向：1=上行、2=下行 */
  Direction?: number;
  StartPoint?: string | null;
  EndPoint?: string | null;
  MainFirstTime?: string;
  MainLastTime?: string;
  SubFirstTime?: string;
  SubLastTime?: string;
  UpLength?: number;
  DownLength?: number;
  Type?: number;
}

interface RawGpsResponse {
  /** 字符串形式的 JS 数组，需要二次 JSON.parse */
  lineGpsList?: unknown;
  lineStationInfos?: unknown;
}

interface RawVehicle {
  LineName?: string;
  LineId?: string;
  VehicleNo?: string;
  VehicleLicence?: string;
  DeviceId?: string;
  CurrentStationId?: string;
  CurrentStationName?: string;
  SequeNum?: number;
  Longitude?: number;
  Latitude?: number;
  CongestedState?: number;
  IsOperate?: boolean;
}

/** 源站方向 1/2 → 项目 0/1；未知按上行兜底 */
function lineDirection(record: RawLineRecord): Direction {
  return record.Direction === 2 ? 1 : 0;
}

/**
 * 线路时间格式化：`2026/10/21 7:10:00` → `07:10`（补零到 HH:mm）。
 * 07 的时间是「日期 + 时间」，不能直接截字符串；非法/缺失返回 undefined（不编造）。
 */
function formatClock(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(value.trim());
  if (!match) return undefined;
  const hour = Number.parseInt(match[1] ?? "", 10);
  const minute = match[2];
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || minute === undefined) return undefined;
  return `${String(hour).padStart(2, "0")}:${minute}`;
}

/**
 * 页面把 LineId 里的 `$` 渲染成 `_`、请求前再换回 `$`（10_linesearch.html 的 replaceAll）。
 * 我们拿到的 nativeId 是接口原始 LineId，正常情况下不含下划线；这里按页面逻辑兜底转换。
 */
function normalizeLineIdForApi(lineId: string): string {
  return lineId.replace(/_/g, "$");
}

function createGuolang07Adapter(config: AdapterConfig): BusAdapter {
  const company: CompanyId = config.company;
  const baseUrl = config.baseUrl;
  const fetchImpl: FetchLike | undefined = config.fetchImpl;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);

  /** 全量线路原始记录（88 条），listLines/getLine 共用；一次请求 56KB，缓存 1h */
  async function loadLineRecords(ctx: AdapterContext): Promise<RawLineRecord[]> {
    return memoize<RawLineRecord[]>(ctx.cache, LINES_CACHE_KEY, { ttlSeconds: TTL.lines }, async () => {
      const url = joinUrl(baseUrl, LINE_LIST_PATH);
      const data = await postForm<unknown>(ctx, company, url, {
        lineName: "",
        domainId: "false",
        factoryType: "",
        factoryTypeSort: "",
      });
      if (!Array.isArray(data)) {
        throw new UpstreamError({
          company,
          url,
          kind: "schema",
          message: "GetLineInfoByLine 响应结构不符：期望数组",
        });
      }
      return data as RawLineRecord[];
    });
  }

  /** 线路详情/实时共用的 GPS 接口；不同 TTL 用不同 cache key（详情 1h、车辆 8s） */
  async function fetchGps(
    ctx: AdapterContext,
    nativeId: string,
    direction: Direction,
  ): Promise<{ raw: RawGpsResponse; url: string }> {
    const url = joinUrl(
      baseUrl,
      `${GPS_PATH}?lineid=${encodeURIComponent(normalizeLineIdForApi(nativeId))}&direction=${direction + 1}&domainId=false`,
    );
    const raw = await getJson<RawGpsResponse>(ctx, company, url);
    return { raw: asRecord(raw) ?? {}, url };
  }

  /** lineGpsList：字符串 → JSON.parse；空/缺省 → []；非法 → UpstreamError(kind=parse) */
  function parseVehicleList(raw: RawGpsResponse, url: string): RawVehicle[] {
    const value = raw.lineGpsList;
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value as RawVehicle[]; // 容错：源站以后若直接给数组
    if (typeof value !== "string") {
      throw new UpstreamError({
        company,
        url,
        kind: "parse",
        message: "lineGpsList 既不是字符串也不是数组",
      });
    }
    const text = value.trim();
    if (text === "") return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      throw new UpstreamError({
        company,
        url,
        kind: "parse",
        message: `lineGpsList 不是合法 JSON：${text.slice(0, 120)}`,
        cause,
      });
    }
    if (!Array.isArray(parsed)) {
      throw new UpstreamError({ company, url, kind: "parse", message: "lineGpsList 解析结果不是数组" });
    }
    return parsed as RawVehicle[];
  }

  function buildSummary(record: RawLineRecord): LineSummary | null {
    const nativeId = pickString(record as unknown as Record<string, unknown>, ["LineId"]);
    const code = pickString(record as unknown as Record<string, unknown>, ["Name"]);
    const alias = pickString(record as unknown as Record<string, unknown>, ["AliasName"]);
    if (!nativeId || (!code && !alias)) return null;

    const direction = lineDirection(record);
    const firstTime = formatClock(record.MainFirstTime);
    const lastTime = formatClock(record.MainLastTime);
    const summary: LineSummary = {
      id: lineGlobalId(company, nativeId, direction),
      company,
      nativeId,
      name: alias ?? code ?? "",
      direction,
      realtime: true,
      extra: {
        // Main 时间用于 first/last；Sub 时间按交接约定放 extra（两套时刻表都在响应里）
        subFirstTime: formatClock(record.SubFirstTime),
        subLastTime: formatClock(record.SubLastTime),
        subFirstTimeRaw: record.SubFirstTime,
        subLastTimeRaw: record.SubLastTime,
        upLength: record.UpLength,
        downLength: record.DownLength,
        type: record.Type,
      },
    };
    if (code !== undefined) summary.code = code;
    const dumpEnds = lineEnds07[`${company}:${nativeId}:${direction}`];
    const startStation =
      pickString(record as unknown as Record<string, unknown>, ["StartPoint"]) ?? dumpEnds?.start;
    const endStation =
      pickString(record as unknown as Record<string, unknown>, ["EndPoint"]) ?? dumpEnds?.end;
    if (startStation !== undefined) summary.startStation = startStation;
    if (endStation !== undefined) summary.endStation = endStation;
    if (firstTime !== undefined) summary.firstTime = firstTime;
    if (lastTime !== undefined) summary.lastTime = lastTime;
    return summary;
  }

  async function findLineRecord(
    ctx: AdapterContext,
    nativeId: string,
    direction: Direction,
  ): Promise<RawLineRecord | undefined> {
    const records = await loadLineRecords(ctx);
    return records.find((record) => record.LineId === nativeId && lineDirection(record) === direction);
  }

  return {
    company,
    meta,

    /** 88 条记录 → 88 条 summary（44 条线路 × 方向 1/2，天然各一条，无需去重） */
    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const c = withFetch(ctx, fetchImpl);
      const records = await loadLineRecords(c);
      const summaries: LineSummary[] = [];
      for (const record of records) {
        const summary = buildSummary(record);
        if (summary) summaries.push(summary);
      }
      return summaries;
    },

    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const c = withFetch(ctx, fetchImpl);
      const cached = await memoize<{ stations: StationInfo[]; fetchedAt: string }>(
        c.cache,
        `07:detail:${nativeId}:${direction}`,
        { ttlSeconds: TTL.lineDetail },
        async () => {
          const { raw } = await fetchGps(c, nativeId, direction);
          const rawStations = Array.isArray(raw.lineStationInfos) ? raw.lineStationInfos : [];
          const stations: StationInfo[] = [];
          const sorted = [...rawStations]
            .map((item) => asRecord(item))
            .filter((item): item is Record<string, unknown> => item !== undefined)
            .sort(
              (a, b) =>
                (pickNumber(a, ["SequeNum"]) ?? 0) - (pickNumber(b, ["SequeNum"]) ?? 0),
            );
          for (const item of sorted) {
            const seq = pickNumber(item, ["SequeNum"]);
            const stationSeq = seq !== undefined && seq > 0 ? Math.trunc(seq) : stations.length + 1;
            const name = pickString(item, ["StationName"]) ?? "";
            if (name === "") continue;
            // 站点坐标全 0（07 部署没维护站点经纬度）→ 先按离线地理编码表补，补不到才是无坐标
            stations.push(
              withStationCoords(
                noCoordStation(company, `${nativeId}#${direction}#${stationSeq}`, name, stationSeq),
                STATION_COORDS_07,
              ),
            );
          }
          // 某些线路若源站确实没有站表，返回空列表让前端展示「无站点」，不当作错误
          return { stations, fetchedAt: isoTime(c.now()) };
        },
      );

      const record = await findLineRecord(c, nativeId, direction).catch(() => undefined);
      const stations = cached.stations;
      const startStation =
        pickString((record ?? {}) as unknown as Record<string, unknown>, ["StartPoint"]) ??
        stations[0]?.name;
      const endStation =
        pickString((record ?? {}) as unknown as Record<string, unknown>, ["EndPoint"]) ??
        stations[stations.length - 1]?.name;
      const code = pickString((record ?? {}) as unknown as Record<string, unknown>, ["Name"]);
      const alias = pickString((record ?? {}) as unknown as Record<string, unknown>, ["AliasName"]);

      const detail: LineDetail = {
        id: lineGlobalId(company, nativeId, direction),
        company,
        nativeId,
        name: alias ?? code ?? `线路 ${nativeId}`,
        direction,
        realtime: true,
        // 折线来自高德驾车路径规划离线生成（scripts/build-polylines.ts），仅展示线路走向
        polyline: (polyline07[`${company}:${nativeId}:${direction}`] ?? []).map(([lng, lat]) => ({ lng, lat })),
        stations,
        fetchedAt: cached.fetchedAt,
        extra: { noCoord: true },
      };
      if (code !== undefined) detail.code = code;
      if (startStation !== undefined) detail.startStation = startStation;
      if (endStation !== undefined) detail.endStation = endStation;
      const firstTime = formatClock(record?.MainFirstTime);
      const lastTime = formatClock(record?.MainLastTime);
      if (firstTime !== undefined) detail.firstTime = firstTime;
      if (lastTime !== undefined) detail.lastTime = lastTime;
      return detail;
    },

    /**
     * 实时车辆：同一个 GPS 接口，lineGpsList 二次 JSON.parse；
     * 坐标 WGS-84 → GCJ-02，原始坐标在 extra.rawPoint。
     */
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      const c = withFetch(ctx, fetchImpl);
      return memoize<Vehicle[]>(
        c.cache,
        `07:vehicles:${nativeId}:${direction}`,
        { ttlSeconds: TTL.vehicles },
        async () => {
          const { raw, url } = await fetchGps(c, nativeId, direction);
          const list = parseVehicleList(raw, url);
          const capturedAt = isoTime(c.now());
          const lineId = lineGlobalId(company, nativeId, direction);
          const vehicles: Vehicle[] = [];
          for (const item of list) {
            const rawVehicle = asRecord(item);
            if (!rawVehicle) continue;
            const rawPoint = pickPoint(rawVehicle, WGS_LNG_KEYS, WGS_LAT_KEYS);
            if (!rawPoint) continue; // 没坐标的车辆地图画不出来，丢弃
            const point: GeoPoint = wgs84ToGcj02(rawPoint);
            const plate = pickString(rawVehicle, ["VehicleLicence"]);
            const id =
              pickString(rawVehicle, ["VehicleNo", "DeviceId"]) ?? plate ?? "unknown";
            const stopIndex = pickNumber(rawVehicle, ["SequeNum"]);
            const lineName = pickString(rawVehicle, ["LineName"]);
            const vehicle: Vehicle = {
              id,
              company,
              lineId,
              point,
              direction,
              capturedAt,
              extra: {
                // 保留源站原始 WGS-84 坐标与实时状态，方便白天复核转换是否正确
                rawPoint: { lng: rawPoint.lng, lat: rawPoint.lat },
                deviceId: pickString(rawVehicle, ["DeviceId"]),
                currentStationId: pickString(rawVehicle, ["CurrentStationId"]),
                currentStationName: pickString(rawVehicle, ["CurrentStationName"]),
                congestedState: pickNumber(rawVehicle, ["CongestedState"]),
                isOperate: rawVehicle.IsOperate,
              },
            };
            if (plate !== undefined) vehicle.plate = plate;
            if (lineName !== undefined) vehicle.lineName = lineName;
            if (stopIndex !== undefined) vehicle.stopIndex = Math.trunc(stopIndex);
            const currentStationId = pickString(rawVehicle, ["CurrentStationId"]);
            const currentStationName = pickString(rawVehicle, ["CurrentStationName"]);
            if (currentStationId !== undefined) vehicle.currentStationId = currentStationId;
            if (currentStationName !== undefined) vehicle.currentStationName = currentStationName;
            vehicles.push(vehicle);
          }
          return vehicles;
        },
      );
    },

    /**
     * 站名联想：POST GetStationName → ["客运中心","客运中心站"]。
     * 导航到具体站点后再用 getLine 查该线路站点；07 没有站点坐标/到站预测。
     */
    async searchStations(query: string, ctx: AdapterContext): Promise<StationInfo[]> {
      const c = withFetch(ctx, fetchImpl);
      const keyword = query.trim();
      if (keyword === "") return [];
      const names = await memoize<string[]>(
        c.cache,
        `07:stations:${keyword}`,
        { ttlSeconds: TTL.stationSearch },
        async () => {
          const url = joinUrl(baseUrl, STATION_NAME_PATH);
          const data = await postForm<unknown>(c, company, url, {
            stationName: keyword,
            domainId: "false",
          });
          if (!Array.isArray(data)) {
            throw new UpstreamError({
              company,
              url,
              kind: "schema",
              message: "GetStationName 响应结构不符：期望字符串数组",
            });
          }
          return data.filter((item): item is string => typeof item === "string" && item.trim() !== "");
        },
      );

      const stations: StationInfo[] = [];
      const seen = new Set<string>();
      for (const rawName of names) {
        const name = rawName.trim();
        if (seen.has(name)) continue;
        seen.add(name);
        // 站名即 nativeId（07 的站点 id 只在某条线路的站序上下文里有意义）
        stations.push(noCoordStation(company, name, name, 0));
        if (stations.length >= STATION_SEARCH_LIMIT) break;
      }
      return stations;
    },
  };
}

export { createGuolang07Adapter };
