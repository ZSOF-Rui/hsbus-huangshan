/**
 * 09 黄山区公交（diiing 平台，小程序「黄山区掌上公交」逆向）。
 *
 * - 匿名 POST JSON：基地址 `https://hs.diiing.cn:9443/api`，成功判定 `retcode==="0"`
 * - cityId=341000（源码字面量 341e3）；radius ≤5000
 * - 线路：route/combobox/search 返回「每方向一条 routeCode」（17 条物理线 × 双向），
 *   按 routeName 两两配对：第一条=方向0，反向条=方向1；nativeId 取方向0的 routeCode
 * - 站点：stop/near 返回 144 个站带 GCJ 坐标；详情 stops 只有 stopCode/seqNo，用坐标表 join
 * - 实时：⚠️ curStop/onStopBus 是「离请求坐标最近的站」，不是车辆位置（判定实验：换坐标就变，
 *   北京坐标也能“定位”出市政转盘），禁止用来合成车辆。平台真实能力是「站点中心到站状态」
 *   （routeDetail 传 stopCode → buses[0].model 0=已到站/1=即将到站/…），需要前端「选站等车」交互，
 *   聚合站当前未接入 → getVehicles 返回空，明确标为无实时，不伪造车辆位置。
 *
 * 注意：hs.diiing.cn:9443 是自签/弱证书。禁止用进程级 NODE_TLS_REJECT_UNAUTHORIZED=0（会削弱 01/02 等所有源的 TLS）；\n * 正确做法：只给 09 的 fetch 挂自定义 Agent（Node 侧 rejectUnauthorized:false）或经自控反代终结 TLS。
 * 或在反向代理层终结 TLS；Workers 默认拒绝该证书，部署时需代理中转（见 HANDOFF）。
 */
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { UpstreamError } from "../errors.ts";
import type { Direction, GeoPoint, LineDetail, LineSummary, StationInfo, Vehicle } from "../types.ts";
import { getCompanyMeta } from "../companies.ts";
import { asRecord, expectArray, lineGlobalId, memoize, pickString, withFetch } from "./common.ts";
import { polyline09 } from "./data/polyline-09.ts";

const CITY_ID = 341000;
const CENTER = { lat: 30.295056, lon: 118.137605 };
const RADIUS = 5000;
const ROUTES_PATH = "boardapp/mini/route/combobox/search";
const STOPS_PATH = "boardapp/mini/stop/near";
const DETAIL_PATH = "boardapp/mini/route/detail";

const TTL = { lines: 3600, stops: 3600, detail: 15 } as const;

interface RawRoute {
  routeCode?: string;
  routeName?: string;
  origin?: string;
  terminal?: string;
  firstBus?: string;
  lastBus?: string;
  price?: string;
  status?: string;
}

interface RawStop {
  stopCode?: string;
  stopName?: string;
  coordinate?: string;
}

interface RawStopDetail extends RawStop {
  seqNo?: number;
  curStop?: boolean;
  onStopBus?: boolean;
  outStopBus?: boolean;
}

interface RawBus {
  licensePlate?: string | null;
  model?: string | null;
  last?: string | null;
}

interface RawDetail {
  routeCode?: string;
  reverseRouteCode?: string;
  routeName?: string;
  origin?: string;
  terminal?: string;
  firstBus?: string;
  lastBus?: string;
  price?: string;
  model?: string | null;
  stops?: RawStopDetail[];
  buses?: RawBus[];
}

function hhmm(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const m = /^(\d{1,2}):(\d{2})/.exec(value);
  return m ? `${m[1]!.padStart(2, "0")}:${m[2]}` : undefined;
}

function parseLngLat(value: string | undefined): GeoPoint | null {
  if (!value) return null;
  const [lngText, latText] = value.split(",");
  const lng = Number(lngText);
  const lat = Number(latText);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng <= 0 || lat <= 0) return null;
  return { lng, lat };
}

export function createDiiing09Adapter(config: AdapterConfig): BusAdapter {
  const company = config.company;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const fetchImpl = config.fetchImpl;

  async function post<T>(ctx: AdapterContext, path: string, body: Record<string, unknown>): Promise<T> {
    const c = withFetch(ctx, fetchImpl);
    const url = `${baseUrl}/${path}`;
    let response: Awaited<ReturnType<typeof c.fetch>>;
    try {
      response = await c.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
    } catch (cause) {
      throw new UpstreamError({ company, url, kind: "network", message: "源站网络请求失败（自签证书需做 TLS 处理）", cause });
    }
    if (!response.ok) {
      throw new UpstreamError({ company, url, kind: "http", status: response.status, message: `源站返回 HTTP ${response.status}` });
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      throw new UpstreamError({ company, url, kind: "parse", message: "源站返回非 JSON", cause });
    }
    const envelope = asRecord(parsed);
    if (!envelope) throw new UpstreamError({ company, url, kind: "schema", message: "源站响应结构不符" });
    const retcode = pickString(envelope, ["retcode"]);
    if (retcode !== "0") {
      throw new UpstreamError({
        company,
        url,
        kind: "http",
        message: `源站错误 retcode=${retcode ?? "?"} ${pickString(envelope, ["retmsg"]) ?? ""}`,
      });
    }
    return envelope.data as T;
  }

  async function loadRoutes(ctx: AdapterContext): Promise<RawRoute[]> {
    const c = withFetch(ctx, fetchImpl);
    return memoize<RawRoute[]>(c.cache, "09:routes", { ttlSeconds: TTL.lines }, async () => {
      const data = await post<unknown>(c, ROUTES_PATH, {
        cityId: CITY_ID,
        lat: CENTER.lat,
        lon: CENTER.lon,
        radius: RADIUS,
        routeName: "",
        status: 1,
        page: 1,
        pageSize: 100,
      });
      return expectArray<RawRoute>(company, `${baseUrl}/${ROUTES_PATH}`, data);
    });
  }

  /** 按 routeName 配对：同名的两条互为反向；返回 [方向0, 方向1] */
  function pairRoutes(routes: readonly RawRoute[]): Array<[RawRoute, RawRoute]> {
    const byName = new Map<string, RawRoute[]>();
    for (const route of routes) {
      const name = route.routeName ?? "";
      if (name === "" || !route.routeCode) continue;
      const list = byName.get(name) ?? [];
      list.push(route);
      byName.set(name, list);
    }
    const pairs: Array<[RawRoute, RawRoute]> = [];
    for (const list of byName.values()) {
      for (let i = 0; i < list.length; i += 2) {
        const a = list[i]!;
        const b = list[i + 1] ?? a;
        pairs.push([a, b]);
      }
    }
    return pairs;
  }

  async function loadStopCoords(ctx: AdapterContext): Promise<Map<string, GeoPoint>> {
    const c = withFetch(ctx, fetchImpl);
    return memoize<Map<string, GeoPoint>>(c.cache, "09:stops", { ttlSeconds: TTL.stops }, async () => {
      const map = new Map<string, GeoPoint>();
      try {
        const data = await post<unknown>(c, STOPS_PATH, {
          cityId: CITY_ID,
          lat: CENTER.lat,
          lon: CENTER.lon,
          radius: RADIUS,
          page: 1,
          pageSize: 500,
          routeName: "",
        });
        for (const item of expectArray<RawStop>(company, `${baseUrl}/${STOPS_PATH}`, data)) {
          if (!item.stopCode) continue;
          const point = parseLngLat(item.coordinate);
          if (point) map.set(item.stopCode, point);
        }
      } catch {
        // 坐标接口失败不影响主流程（站点退化为无坐标）
      }
      return map;
    });
  }

  async function loadDetail(ctx: AdapterContext, routeCode: string): Promise<RawDetail> {
    const c = withFetch(ctx, fetchImpl);
    return memoize<RawDetail>(c.cache, `09:detail:${routeCode}`, { ttlSeconds: TTL.detail }, async () => {
      const data = await post<unknown>(c, DETAIL_PATH, {
        cityId: CITY_ID,
        lat: CENTER.lat,
        lon: CENTER.lon,
        routeCode,
        stopCode: "",
      });
      const record = asRecord(data);
      if (!record) throw new UpstreamError({ company, url: `${baseUrl}/${DETAIL_PATH}`, kind: "schema", message: "线路详情结构不符" });
      return record as RawDetail;
    });
  }

  /** 物理线对 → 某方向的实际 routeCode */
  async function resolveRouteCode(ctx: AdapterContext, nativeId: string, direction: Direction): Promise<string> {
    const routes = await loadRoutes(ctx);
    const pairs = pairRoutes(routes);
    const pair = pairs.find(([a, b]) => a.routeCode === nativeId || b.routeCode === nativeId);
    if (!pair) return nativeId;
    return (pair[direction] ?? pair[0]).routeCode ?? nativeId;
  }

  return {
    company,
    meta,

    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const routes = await loadRoutes(ctx);
      const summaries: LineSummary[] = [];
      for (const pair of pairRoutes(routes)) {
        for (const direction of [0, 1] as const) {
          const entry = pair[direction] ?? pair[0];
          const nativeId = pair[0].routeCode!;
          const summary: LineSummary = {
            id: lineGlobalId(company, nativeId, direction),
            company,
            nativeId,
            code: entry.routeCode,
            name: entry.routeName ?? nativeId,
            direction,
            realtime: true,
            extra: { routeCode: entry.routeCode, reverseRouteCode: pair[1].routeCode },
          };
          if (entry.origin) summary.startStation = entry.origin;
          if (entry.terminal) summary.endStation = entry.terminal;
          const first = hhmm(entry.firstBus);
          const last = hhmm(entry.lastBus);
          if (first) summary.firstTime = first;
          if (last) summary.lastTime = last;
          summaries.push(summary);
        }
      }
      return summaries;
    },

    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const routeCode = await resolveRouteCode(ctx, nativeId, direction);
      const [detail, coords] = await Promise.all([loadDetail(ctx, routeCode), loadStopCoords(ctx)]);
      const stations: StationInfo[] = [];
      for (const stop of detail.stops ?? []) {
        if (!stop.stopCode || !stop.stopName) continue;
        const seq = stop.seqNo ?? stations.length + 1;
        const point = coords.get(stop.stopCode);
        const station: StationInfo = {
          id: `${company}:${nativeId}#${direction}#${seq}`,
          nativeId: `${nativeId}#${direction}#${seq}`,
          name: stop.stopName,
          seq,
          point: point ?? { lng: 0, lat: 0 },
          ...(point ? {} : { extra: { noCoord: true } }),
        };
        stations.push(station);
      }
      const summaryBase: LineSummary = {
        id: lineGlobalId(company, nativeId, direction),
        company,
        nativeId,
        name: detail.routeName ?? `线路 ${nativeId}`,
        direction,
        realtime: true,
      };
      if (detail.origin) summaryBase.startStation = detail.origin;
      if (detail.terminal) summaryBase.endStation = detail.terminal;
      const first = hhmm(detail.firstBus);
      const last = hhmm(detail.lastBus);
      if (first) summaryBase.firstTime = first;
      if (last) summaryBase.lastTime = last;
      return {
        ...summaryBase,
        polyline: (polyline09[`${company}:${nativeId}:${direction}`] ?? []).map(([lng, lat]) => ({ lng, lat })),
        stations,
        fetchedAt: new Date(ctx.now()).toISOString(),
        extra: { model: detail.model ?? null, routeCode, reverseRouteCode: detail.reverseRouteCode },
      };
    },

    /** 站点级车辆：curStop/onStopBus 标记；model=4/98/99 时返回空（收班/等发车/无信息） */
    /**
     * 站点中心到站状态：对每个站用 routeDetail 传 stopCode 查 buses[0].model
     * （0=已到站 / 1=即将到站）；只把这两个状态合成「站点级车辆」卡片，
     * 展示的是「该站有车到站」，不是车辆 GPS 位置（curStop 已证伪，禁止使用）。
     * 运营外 model=4/98/99 时自然为空。
     */
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      const routeCode = await resolveRouteCode(ctx, nativeId, direction);
      const [detail, coords] = await Promise.all([loadDetail(ctx, routeCode), loadStopCoords(ctx)]);
      const stops = (detail.stops ?? []).filter((stop) => stop.stopCode && stop.stopName);
      const results: Array<{ stop: RawStopDetail; status: RawDetail | null }> = [];
      const concurrency = 6;
      for (let i = 0; i < stops.length; i += concurrency) {
        const batch = stops.slice(i, i + concurrency);
        const settled = await Promise.all(
          batch.map(async (stop) => {
            try {
              const status = await memoize<RawDetail | null>(
                ctx.cache,
                `09:stopstatus:${routeCode}:${stop.stopCode ?? ""}`,
                { ttlSeconds: 15 },
                async () => {
                  const data = await post<RawDetail>(ctx, DETAIL_PATH, {
                    cityId: CITY_ID,
                    lat: CENTER.lat,
                    lon: CENTER.lon,
                    routeCode,
                    stopCode: stop.stopCode,
                  });
                  return asRecord(data) as RawDetail | null;
                },
              );
              return { stop, status };
            } catch {
              return { stop, status: null };
            }
          }),
        );
        results.push(...settled);
      }
      const vehicles: Vehicle[] = [];
      for (const { stop, status } of results) {
        const model = status?.buses?.[0]?.model ?? status?.model ?? null;
        if (model !== "0" && model !== "1") continue;
        const seq = stop.seqNo ?? 0;
        const point = coords.get(stop.stopCode ?? "") ?? null;
        const vehicle: Vehicle = {
          id: `${company}:${routeCode}:${stop.stopCode ?? seq}`,
          company,
          lineId: lineGlobalId(company, nativeId, direction),
          lineName: detail.routeName,
          point: point ?? { lng: 0, lat: 0 },
          direction,
          stopIndex: seq,
          currentStationName: stop.stopName,
          capturedAt: new Date(ctx.now()).toISOString(),
          extra: { stationLevel: true, model, modelText: model === "0" ? "已到站" : "即将到站", ...(point ? {} : { noCoord: true }) },
        };
        const plate = status?.buses?.[0]?.licensePlate ?? undefined;
        if (plate) vehicle.plate = plate;
        vehicles.push(vehicle);
      }
      return vehicles;
    },

    async searchStations(query: string, ctx: AdapterContext): Promise<StationInfo[]> {
      const keyword = query.trim();
      if (keyword === "") return [];
      const c = withFetch(ctx, fetchImpl);
      const data = await post<unknown>(c, STOPS_PATH, {
        cityId: CITY_ID,
        lat: CENTER.lat,
        lon: CENTER.lon,
        radius: RADIUS,
        page: 1,
        pageSize: 500,
        routeName: "",
      });
      const stations: StationInfo[] = [];
      for (const item of expectArray<RawStop>(company, `${baseUrl}/${STOPS_PATH}`, data)) {
        if (!item.stopName || !item.stopName.includes(keyword)) continue;
        const point = parseLngLat(item.coordinate);
        const nativeId = item.stopCode ?? item.stopName;
        const station: StationInfo = {
          id: `${company}:${nativeId}`,
          nativeId,
          name: item.stopName,
          seq: 1,
          point: point ?? { lng: 0, lat: 0 },
          ...(point ? {} : { extra: { noCoord: true } }),
        };
        stations.push(station);
      }
      return stations;
    },
  };
}
