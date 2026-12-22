/**
 * 01 黄山市公交 —— uni-app + api-gateway 多租户 SaaS。
 *
 * 接口事实（2026-10-20 probe4 实测）：
 * - 登录 POST `home/api/home/login_rs_wx`（form: userName/password/domainCode=hsgj）
 *   → `{code:0,value:"<32 位 token>"}`，之后请求头 `Authorization: token <token>`
 * - 线路 `GetAllLine`：46 条，含双向站表（注意：GetAllLine 里站点条目的 isStation 也是 0，
 *   不能按 isStation 过滤；GetLineInfo 才是 1=站点、0=轨迹点）
 * - 详情 `GetLineInfo`：服务端忽略 direction，两种 direction 返回同字节，按 direction 自选 Up/Down
 * - 实时 `GetLineVehicle`：深夜 `{code:0,value:[]}`；白天字段已确认
 *   （VehicleLicence=车牌/VehicleNo=车辆编号/CurrentStationId…），见 mapUniAppVehicle
 * - 站点实时 `GetVehicleByStationId`：站点→线路→RealVehicleList 嵌套，前端只用了
 *   DistanceByStations / DistanceByMinutes 两个字段（01 前端 chunk 证据）
 * - 站点模糊 `GetVehicleByStationFuzzy`：实测直接返回全市 2808 个站点（服务端没过滤），
 *   所以本地必须按 StationName includes 过滤；响应约 1MB，必须缓存
 *
 * 坐标系：01 给的就是 GCJ-02，直接用。
 */

import { isoTime, joinUrl } from "../adapter.ts";
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { TTL } from "../cache.ts";
import { getCompanyMeta } from "../companies.ts";
import { isValidPoint } from "../coord.ts";
import { UpstreamError } from "../errors.ts";
import type { FetchLike } from "../fetch-types.ts";
import { getJson, postForm } from "../http.ts";
import type {
  Arrival,
  CompanyId,
  Direction,
  GeoPoint,
  LineDetail,
  LineSummary,
  StationInfo,
  Vehicle,
} from "../types.ts";
import { wgs84ToGcj02 } from "../coord.ts";
import {
  asRecord,
  coordStation,
  expectArray,
  lineGlobalId,
  memoize,
  normalizeDirection,
  pickNumber,
  pickPoint,
  pickString,
  stationGlobalId,
  tolerantArrival,
  withFetch,
} from "./common.ts";

// ---- 源站配置（凭据不写入源码，由运行环境注入） ----
function readEnv(name: string): string {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.[name]?.trim() ?? "";
}
// 公开仓库不包含源站登录凭据；自托管时通过环境变量提供。
// 未配置时使用占位值，仅能跑通离线单测，真实源站登录会失败并返回明确错误。
const LOGIN_USER = readEnv("HSBUS_01_LOGIN_USER") || "demo-user";
const LOGIN_PASSWORD = readEnv("HSBUS_01_LOGIN_PASSWORD") || "demo-password";
const DOMAIN_CODE = "hsgj";
const LOGIN_PATH = "home/api/home/login_rs_wx";
const ALL_LINE_PATH = "resource/api/BaseData/GetAllLine";
const LINE_INFO_PATH = "resource/api/BaseData/GetLineInfo";
const LINE_VEHICLE_PATH = "forecast/api/RealData/GetLineVehicle";
const STATION_VEHICLE_PATH = "forecast/api/BusApp/GetVehicleByStationId";
const STATION_FUZZY_PATH = "forecast/api/BusApp/GetVehicleByStationFuzzy";

/** 产品要求隐藏的 01 线路名关键词：历史系统线/重复覆盖线（2026-10 产品确认） */
const HIDDEN_LINE_KEYWORDS = ["老系统", "徽州区", "屯休公交", "屯歙公交"];

const TOKEN_CACHE_KEY = "01:token";
const FUZZY_RESULT_LIMIT = 30;

// 01 坐标字段大小写不统一，按序取第一个命中；车辆位置白天已确认为 Longitude/Latitude（GCJ-02）
const LNG_KEYS = ["Longitude", "Lng", "lng", "longitude", "Lon", "lon"] as const;
const LAT_KEYS = ["Latitude", "Lat", "lat", "latitude"] as const;

interface ApiBox<T> {
  code?: number;
  message?: string;
  value?: T;
}

interface RawStationPoint {
  isStation?: number;
  LineId?: string;
  StationId?: string;
  StationName?: string;
  Direction?: number;
  SequeNum?: number;
  Longitude?: number;
  Latitude?: number;
}

interface RawLine {
  LineId?: string;
  LineName?: string;
  AliasName?: string;
  Type?: number;
  MFirstTime?: string;
  MLastTime?: string;
  SFirstTime?: string;
  SLastTime?: string;
  UpStationList?: RawStationPoint[];
  DownStationList?: RawStationPoint[];
}

interface RawStationVehicles {
  Longitude?: number;
  Latitude?: number;
  Distance?: number;
  StationName?: string;
  StationId?: string;
  StationVehicles?: Array<{
    LineName?: string;
    LineId?: string;
    Direction?: number;
    FirstTime?: string;
    LastTime?: string;
    BeginStation?: string;
    EndStation?: string;
    RealVehicleList?: unknown[];
  }>;
}

/** 追加 query 参数（值为 string，避免 URLSearchParams 对数组/undefined 的额外行为） */
function withQuery(url: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params).toString();
  return search === "" ? url : `${url}?${search}`;
}

/** 鉴权失败的业务 code（token 过期 / 未登录；1102001 是 domainCode 缺失时也会出现的码） */
function isAuthFailureCode(code: number | undefined): boolean {
  return code === 1102001 || code === 401 || code === 403 || code === 1001;
}

function createUniApp01Adapter(config: AdapterConfig): BusAdapter {
  const company: CompanyId = config.company;
  const baseUrl = config.baseUrl;
  const fetchImpl: FetchLike | undefined = config.fetchImpl;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);

  /** 登录换 token：失败一律视为上游异常（登录凭据由运行环境注入，缺失时返回配置错误） */
  async function login(ctx: AdapterContext): Promise<string> {
    const url = joinUrl(baseUrl, LOGIN_PATH);
    const box = await postForm<ApiBox<string>>(ctx, company, url, {
      userName: LOGIN_USER,
      password: LOGIN_PASSWORD,
      domainCode: DOMAIN_CODE,
    });
    if (box.code !== 0 || typeof box.value !== "string" || box.value === "") {
      throw new UpstreamError({
        company,
        url,
        kind: "schema",
        message: `登录失败：code=${String(box.code)}${box.message ? ` ${box.message}` : ""}`,
      });
    }
    return box.value;
  }

  /**
   * 带 token 的 GET。token 走 cache.memo（本身单飞），TTL 600s；
   * 遇到 HTTP 401/403 或业务 code 1102001/401/403 时清 token 重登重试一次。
   */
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
        { ttlSeconds: TTL.token, ...(attempt > 0 ? { force: true } : {}) },
        () => login(ctx),
      );
      const url = withQuery(urlWithoutQuery, params);
      lastUrl = url;
      try {
        const box = await getJson<ApiBox<T>>(ctx, company, url, {
          headers: { Authorization: `token ${token}` },
        });
        if (box.code === 0) return { value: box.value as T, url };
        if (attempt === 0 && isAuthFailureCode(box.code)) {
          await ctx.cache.delete(TOKEN_CACHE_KEY);
          continue;
        }
        throw new UpstreamError({
          company,
          url,
          kind: "schema",
          message: `源站业务错误 code=${String(box.code)}${box.message ? `（${box.message}）` : ""}`,
        });
      } catch (cause) {
        // HTTP 层 401/403 也按「token 失效」处理，重登一次
        if (attempt === 0 && cause instanceof UpstreamError && (cause.status === 401 || cause.status === 403)) {
          await ctx.cache.delete(TOKEN_CACHE_KEY);
          continue;
        }
        throw cause;
      }
    }
    throw new UpstreamError({
      company,
      url: lastUrl,
      kind: "network",
      message: "登录重试后仍无法访问源站",
    });
  }

  /** 汉字之间的空格是源站的排版噪声（「机  动  线」），去掉；数字后的空格是分隔（「10路 洋田专线」），保留 */
  function collapseCjkSpacing(value: string): string {
    return value.replace(/([一-鿿])[ \t　]+(?=[一-鿿])/g, "$1");
  }

  /**
   * 01 所有给人看的文本字段统一走这里：线路名、别名、站名、车辆当前/上一站名同源，
   * 只折叠其中一半的话，展示与「车辆在此」比对会各拿一个写法，反而制造不一致。
   */
  function pickText(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
    const value = pickString(record, keys);
    return value === undefined ? undefined : collapseCjkSpacing(value);
  }

  function normalizeLineName(raw: RawLine): string {
    return pickText(raw as unknown as Record<string, unknown>, ["LineName"])
      ?? pickText(raw as unknown as Record<string, unknown>, ["AliasName"])
      ?? "";
  }

  /** 站表按 SequeNum 稳定排序（轨迹点同 Seq 时保留源站数组顺序） */
  function sortBySeq(list: RawStationPoint[]): RawStationPoint[] {
    return [...list].sort((a, b) => (a.SequeNum ?? 0) - (b.SequeNum ?? 0));
  }

  /**
   * 01 源站坐标是 WGS-84（用 AMap POI 实测校准：花鸟市场等 4 站 raw 偏差 418–666m，
   * wgs84ToGcj02 后降到 89–240m；高铁北站也对得上），对外统一 GCJ-02。
   */
  function stationPoint(raw: RawStationPoint): GeoPoint | null {
    const point = pickPoint(raw as unknown as Record<string, unknown>, LNG_KEYS, LAT_KEYS);
    return point ? wgs84ToGcj02(point) : null;
  }

  /** 站点条目（GetLineInfo：isStation=1 才是站点；缺省时全当站点，兼容 GetAllLine 的怪数据） */
  function stationEntries(raw: RawLine, direction: Direction): RawStationPoint[] {
    const list = direction === 0 ? raw.UpStationList : raw.DownStationList;
    if (!Array.isArray(list)) return [];
    const hasFlag = list.some((item) => typeof item.isStation === "number");
    const entries = hasFlag ? list.filter((item) => item.isStation === 1) : list;
    return sortBySeq(entries);
  }

  function buildStation(raw: RawStationPoint, index: number): StationInfo {
    const nativeId = pickString(raw as unknown as Record<string, unknown>, ["StationId"]) ?? `seq:${raw.SequeNum ?? index}`;
    const name = pickText(raw as unknown as Record<string, unknown>, ["StationName"]) ?? "";
    const seq = raw.SequeNum ?? index + 1;
    const point = stationPoint(raw);
    if (!point) {
      // 缺坐标不编造：用 0,0 + extra.noCoord，让前端识别为「无坐标站点」（与 04/05 一致）
      return {
        id: stationGlobalId(company, nativeId),
        nativeId,
        name,
        point: { lng: 0, lat: 0 },
        seq,
        extra: { noCoord: true },
      };
    }
    return coordStation(company, nativeId, name, seq, point);
  }

  function buildSummary(raw: RawLine, direction: Direction): LineSummary | null {
    const nativeId = pickString(raw as unknown as Record<string, unknown>, ["LineId"]);
    const name = normalizeLineName(raw);
    if (!nativeId || name === "") return null;

    const stationList = direction === 0 ? raw.UpStationList : raw.DownStationList;
    const ordered = Array.isArray(stationList) ? sortBySeq(stationList) : [];
    const stationNameOf = (item: RawStationPoint | undefined): string | undefined => {
      if (!item) return undefined;
      return pickText(item as unknown as Record<string, unknown>, ["StationName"]);
    };
    const startStation = stationNameOf(ordered[0]);
    const endStation = stationNameOf(ordered[ordered.length - 1]);

    // 01 前端 chunk 证据（pages-realtime-realtime-detail.js）：
    // initUpStationInfo 用 UpStationList + MFirstTime/MLastTime；
    // initDownStationInfo 用 DownStationList + SFirstTime/SLastTime。
    // 所以 M→上行(direction 0)、S→下行(direction 1)。
    const firstTime = direction === 0 ? raw.MFirstTime : raw.SFirstTime;
    const lastTime = direction === 0 ? raw.MLastTime : raw.SLastTime;

    const summary: LineSummary = {
      id: lineGlobalId(company, nativeId, direction),
      company,
      nativeId,
      name,
      direction,
      realtime: true,
      extra: {
        // 原始 M/S 时间保留，白天复验时可直接核对
        mFirstTime: raw.MFirstTime,
        mLastTime: raw.MLastTime,
        sFirstTime: raw.SFirstTime,
        sLastTime: raw.SLastTime,
        type: raw.Type,
      },
    };
    const alias = pickText(raw as unknown as Record<string, unknown>, ["AliasName"]);
    if (alias !== undefined && alias !== name) summary.alias = alias;
    if (startStation !== undefined) summary.startStation = startStation;
    if (endStation !== undefined) summary.endStation = endStation;
    if (firstTime !== undefined) summary.firstTime = firstTime;
    if (lastTime !== undefined) summary.lastTime = lastTime;
    return summary;
  }

  /**
   * 01 实时车辆字段映射（2026-10-21 白天真实响应确认，见 fixtures/01/60_linevehicle_daytime_d0.json）：
   * `{CurrentStationId, CurrentStationName, PreviousStationId, PreviousStationName, DeviceId,
   *   Longitude, Latitude, VehicleLicence:"皖J90001", VehicleNo:"90001"}`
   * - 车牌是 VehicleLicence（皖J 开头），不是 VehicleNo（车辆内部编号）
   * - id 用 VehicleNo（有业务含义的车辆编号），没有时退回 DeviceId
   * - 站点/设备上下文放 extra，便于前端展示「当前站/上一站」与排障
   */
  function mapUniAppVehicle(
    raw: Record<string, unknown>,
    direction: Direction,
    lineId: string | undefined,
    lineName: string | undefined,
    capturedAt: string,
  ): Vehicle | null {
    const rawPoint = pickPoint(raw, LNG_KEYS, LAT_KEYS);
    if (!rawPoint) return null; // 没坐标的车辆地图画不出来，直接丢弃
    const point = wgs84ToGcj02(rawPoint);

    const licence = pickString(raw, ["VehicleLicence"]);
    const id =
      pickString(raw, ["VehicleNo", "DeviceId", "BusId", "VehicleId", "Id"]) ?? licence ?? "unknown";
    const vehicle: Vehicle = {
      id,
      company,
      point,
      direction,
      capturedAt,
      extra: {
        rawPoint: { lng: rawPoint.lng, lat: rawPoint.lat },
        currentStationId: pickString(raw, ["CurrentStationId"]),
        currentStationName: pickText(raw, ["CurrentStationName"]),
        previousStationId: pickString(raw, ["PreviousStationId"]),
        previousStationName: pickText(raw, ["PreviousStationName"]),
        deviceId: pickString(raw, ["DeviceId"]),
        licence,
      },
    };
    if (lineId !== undefined) vehicle.lineId = lineId;
    if (licence !== undefined) vehicle.plate = licence;
    if (lineName !== undefined) vehicle.lineName = lineName;
    const currentStationId = pickString(raw, ["CurrentStationId"]);
    const currentStationName = pickText(raw, ["CurrentStationName"]);
    const previousStationName = pickText(raw, ["PreviousStationName"]);
    if (currentStationId !== undefined) vehicle.currentStationId = currentStationId;
    if (currentStationName !== undefined) vehicle.currentStationName = currentStationName;
    if (previousStationName !== undefined) vehicle.previousStationName = previousStationName;
    const speed = pickNumber(raw, ["Speed", "speed"]);
    if (speed !== undefined) vehicle.speed = speed;
    const stopIndex = pickNumber(raw, ["SequeNum", "StopIndex", "StationIndex"]);
    if (stopIndex !== undefined) vehicle.stopIndex = Math.trunc(stopIndex);
    return vehicle;
  }

  return {
    company,
    meta,

    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const c = withFetch(ctx, fetchImpl);
      return memoize<LineSummary[]>(c.cache, "01:lines", { ttlSeconds: TTL.lines }, async () => {
        const { value, url } = await requestAuthorized<unknown>(c, ALL_LINE_PATH, {});
        const rawLines = expectArray<unknown>(company, url, value);
        const summaries: LineSummary[] = [];
        for (const item of rawLines) {
          const raw = asRecord(item);
          if (!raw) continue;
          // 产品要求：老系统/徽州区/屯休公交/屯歙公交 属于历史或重复线路，不展示
          const lineName = normalizeLineName(raw as RawLine);
          if (HIDDEN_LINE_KEYWORDS.some((keyword) => lineName.includes(keyword))) continue;
          for (const direction of [0, 1] as const) {
            const summary = buildSummary(raw as RawLine, direction);
            if (summary) summaries.push(summary);
          }
        }
        return summaries;
      });
    },

    /**
     * 线路详情。注意源站忽略 direction（实测两种 direction 同字节），按 direction 自选 Up/Down 站表。
     * 缓存原始响应（含 352/357 条轨迹点），每次按方向组装，避免缓存两遍 128KB 数据。
     */
    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const c = withFetch(ctx, fetchImpl);
      const cached = await memoize<{ raw: RawLine; fetchedAt: string }>(c.cache, 
        `01:lineinfo:${nativeId}`,
        { ttlSeconds: TTL.lineDetail },
        async () => {
          const { value, url } = await requestAuthorized<unknown>(c, LINE_INFO_PATH, { lineId: nativeId });
          const raw = asRecord(value);
          if (!raw) {
            throw new UpstreamError({
              company,
              url,
              kind: "schema",
              message: "GetLineInfo 响应结构不符：value 不是对象",
            });
          }
          return { raw: raw as RawLine, fetchedAt: isoTime(c.now()) };
        },
      );

      const raw = cached.raw;
      const stationList = stationEntries(raw, direction);
      const stations: StationInfo[] = stationList.map((item, index) => buildStation(item, index));

      // 服务端忽略 direction，轨迹点必须按 direction 从对应站表取，否则会把反向轨迹拼进来
      const directionTrack = (direction === 0 ? raw.UpStationList : raw.DownStationList) ?? [];
      const track = directionTrack.filter((item) => item.isStation === 0);
      const polyline: GeoPoint[] = [];
      for (const item of sortBySeq(track)) {
        const point = stationPoint(item);
        if (point) polyline.push(point);
      }

      const summary = buildSummary(raw, direction) ?? {
        id: lineGlobalId(company, nativeId, direction),
        company,
        nativeId,
        name: normalizeLineName(raw),
        direction,
        realtime: true,
      };

      return {
        ...summary,
        stations,
        polyline,
        fetchedAt: cached.fetchedAt,
      };
    },

    /** 实时车辆：深夜空数组；白天字段见 mapUniAppVehicle（GCJ-02，无需坐标转换） */
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      const c = withFetch(ctx, fetchImpl);
      return memoize<Vehicle[]>(c.cache, 
        `01:vehicles:${nativeId}:${direction}`,
        { ttlSeconds: TTL.vehicles },
        async () => {
          const { value, url } = await requestAuthorized<unknown>(c, LINE_VEHICLE_PATH, {
            lineId: nativeId,
            direction: String(direction),
          });
          const list = expectArray<unknown>(company, url, value);
          const capturedAt = isoTime(c.now());
          const lineId = lineGlobalId(company, nativeId, direction);
          const vehicles: Vehicle[] = [];
          for (const item of list) {
            const raw = asRecord(item);
            if (!raw) continue;
            const vehicle = mapUniAppVehicle(raw, direction, lineId, undefined, capturedAt);
            if (vehicle) vehicles.push(vehicle);
          }
          return vehicles;
        },
      );
    },

    /**
     * 站点实时：GetVehicleByStationId → 站点 + 经过线路 + RealVehicleList。
     * 白天字段未知：车辆/到站信息都用容错映射，原始对象放 extra.raw。
     */
    async getStationArrivals(stationNativeId: string, ctx: AdapterContext): Promise<{
      vehicles: Vehicle[];
      arrivals: Arrival[];
    }> {
      const c = withFetch(ctx, fetchImpl);
      return memoize<{ vehicles: Vehicle[]; arrivals: Arrival[] }>(c.cache, 
        `01:station:${stationNativeId}`,
        { ttlSeconds: TTL.arrivals },
        async () => {
          const { value, url } = await requestAuthorized<unknown>(c, STATION_VEHICLE_PATH, {
            stationId: stationNativeId,
          });
          const outer = asRecord(value);
          if (!outer) {
            throw new UpstreamError({
              company,
              url,
              kind: "schema",
              message: "GetVehicleByStationId 响应结构不符：value 不是对象",
            });
          }
          const rawStation = outer as RawStationVehicles;
          const capturedAt = isoTime(c.now());
          const stationName = pickText(outer, ["StationName"]) ?? "";
          const stationNativeIdResolved = pickString(outer, ["StationId"]) ?? stationNativeId;

          const vehicles: Vehicle[] = [];
          const arrivals: Arrival[] = [];
          const stationVehicles = Array.isArray(rawStation.StationVehicles) ? rawStation.StationVehicles : [];
          for (const svRaw of stationVehicles) {
            const sv = asRecord(svRaw);
            if (!sv) continue;
            const lineIdRaw = pickString(sv, ["LineId"]);
            const lineName = pickText(sv, ["LineName"]);
            const direction = normalizeDirection(pickNumber(sv, ["Direction"]), 0);
            const lineId = lineIdRaw ? lineGlobalId(company, lineIdRaw, direction) : undefined;
            const realList = Array.isArray(sv.RealVehicleList) ? sv.RealVehicleList : [];
            for (const rvRaw of realList) {
              const rv = asRecord(rvRaw);
              if (!rv) continue;
              arrivals.push(
                tolerantArrival({
                  company,
                  raw: rv,
                  direction,
                  ...(lineId !== undefined ? { lineId } : {}),
                  ...(lineName !== undefined ? { lineName } : {}),
                  stationId: stationGlobalId(company, stationNativeIdResolved),
                  stationName,
                  capturedAt,
                }),
              );
              const vehicle = mapUniAppVehicle(rv, direction, lineId, lineName, capturedAt);
              if (vehicle) vehicles.push(vehicle);
            }
          }
          return { vehicles, arrivals };
        },
      );
    },

    /**
     * 站点名模糊搜索。源站虽然叫 Fuzzy，实测直接返回全市 2808 个站点（约 1MB），
     * 必须本地过滤 + 长缓存（300s），并按站名去重（同一站名会因多线路出现多次）。
     */
    async searchStations(query: string, ctx: AdapterContext): Promise<StationInfo[]> {
      const c = withFetch(ctx, fetchImpl);
      const keyword = query.trim();
      if (keyword === "") return [];
      const rawList = await memoize<RawStationVehicles[]>(c.cache, 
        `01:stationfuzzy:${keyword}`,
        { ttlSeconds: TTL.stationSearch },
        async () => {
          const { value, url } = await requestAuthorized<unknown>(c, STATION_FUZZY_PATH, {
            stationName: keyword,
          });
          return expectArray<unknown>(company, url, value) as RawStationVehicles[];
        },
      );

      // 按站名去重；同名站点里优先保留「有坐标」的那条（Fuzzy 结果里同一站名可能混有 0,0 脏坐标）
      const byName = new Map<string, StationInfo>();
      for (const item of rawList) {
        const raw = item as unknown as Record<string, unknown>;
        const name = pickText(raw, ["StationName"]) ?? "";
        if (name === "" || !name.includes(keyword)) continue;
        const nativeId = pickString(raw, ["StationId"]) ?? name;
        const point = pickPoint(raw, LNG_KEYS, LAT_KEYS);
        const existing = byName.get(name);
        const existingHasPoint = existing !== undefined && isValidPoint(existing.point);
        if (existing !== undefined && (existingHasPoint || !point)) continue;
        const station: StationInfo = point
          ? coordStation(company, nativeId, name, 1, point)
          : {
              id: stationGlobalId(company, nativeId),
              nativeId,
              name,
              point: { lng: 0, lat: 0 },
              seq: 1,
              extra: { noCoord: true },
            };
        byName.set(name, station);
        if (byName.size >= FUZZY_RESULT_LIMIT) break;
      }
      return [...byName.values()];
    },
  };
}

export { createUniApp01Adapter };
