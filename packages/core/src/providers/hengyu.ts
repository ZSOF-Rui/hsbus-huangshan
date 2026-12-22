/**
 * 04 歙县杭徽 / 08 黄山城际 —— 恒宇电子 LineServer（JSP/Struts2 服务端渲染，同一套代码）。
 *
 * 两个部署只差 baseUrl 与 SumComeTimeA 主机：
 * - 04 baseUrl `http://114.98.232.234:8048/LineServer/`
 * - 08 baseUrl `https://tsgj.weixin4bus.com:50006/LineServer/`
 * - 04 SumComeTimeA `http://114.98.232.234:50004/SumComeTimeA`
 * - 08 SumComeTimeA `http://223.247.206.128:50004/SumComeTimeA`（注意是另一台主机、端口 50004）
 *
 * 方向映射（本文件最重要的一处「为什么」）：
 * - 站点页 JS：`getBusPosition('bus_stop_xx', 0)` / `getBusPosition('bus_stop_sx', 1)`，
 *   且函数里 `station_num = direct==0 ? down_num : up_num`
 *   → direct=0 是下行（xx 表）、direct=1 是上行（sx 表）。
 *   页面表头第一列「下行」+ 右对齐站名 + 紧邻的 bus_stop_xx 也印证同一顺序。
 * - 项目模型 0=上行 / 1=下行（types.ts），所以 `direct=0 → 1`、`direct=1 → 0`。
 * - **站序**：两列站名在本部署里几乎总是同一份（sx 列是 xx 列的副本，不是倒序），
 *   但官方稿（2019 屯歙公交开通：下行 黄山市客运总站→歙县、上行 歙县→黄山市客运总站）
 *   与页头一致 → xx 列顺序 = 下行行驶顺序，上行真实顺序是它的倒序。
 *   因此上行的站序按 xx 列倒置后重新编号（`resolveDirectionCells`）；车辆 passStation
 *   与 SumComeTimeA 的 zd 都是「按 xx 列计数」的源站站序，上行查询/匹配时要换算回源站序号。
 * - SumComeTimeA 的 `sxx` 是页面 `getStationTime(sxx, zd)` 的同一编号：
 *   下行列表调用 `getStationTime('0', 序号)`、上行列表调用 `getStationTime('1', 序号)`，
 *   因此 sxx=0 对应下行、sxx=1 对应上行（`sxx = direction===0 ? 1 : 0`），与 direct 不同值域。
 *   HANDOFF 里「sxx=1|2」的说法与页面实际调用（0/1）不符，以页面为准，已在汇报里列出。
 * - 车辆 `getBusList` 返回的 `sxx`：地图页 `tranCallback` 用 `sxx==0` 选 busicon1，
 *   与 getBusPosition 的 direct 同值域 → 0=下行、1=上行。
 *
 * 坐标系：getBusList 的 lon/lat 是 **BD-09**（页面 `BMap.Convertor.translate(point,0,...)`），
 * 入库前必须 `bd09ToGcj02`。
 *
 * 会话握手（2026-10-20 深夜 Lead 实测发现的线上 0 线路线索）：
 * 不带会话直接 `GET WeiXin!goToLinePage.action` 只会返回 1884B 的通用「线路列表」页
 * （只有两行 6001/6002 文本，没有 lineCode= 链接）；必须先 `GET WeiXin.action` 拿到
 * `Set-Cookie: JSESSIONID=...`，再带 `Cookie` 请求 goToLinePage，才会返回 47KB 的
 * LinePageStyle.jsp（04=33 条 / 08=5 条）。所以这里做「握手 → 缓存 JSESSIONID(300s) →
 * 所有 LineServer 请求带 Cookie」；若响应退化成不含线路链接的通用页，判为会话失效，
 * 清缓存重握手一次再重试。
 */

import { isoTime, joinUrl } from "../adapter.ts";
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { TTL } from "../cache.ts";
import { getCompanyMeta } from "../companies.ts";
import { bd09ToGcj02 } from "../coord.ts";
import { BadRequestError, NotFoundError, UpstreamError } from "../errors.ts";
import type { FetchLike } from "../fetch-types.ts";
import { getText, requestText } from "../http.ts";
import { parseJsArray, parseJsonp } from "../parse/index.ts";
import {
  decodeHtmlEntities,
  escapeRegExp,
  htmlToText,
  normalizeWhitespace,
  parseTimeRange,
  stripBom,
} from "../text.ts";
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
import {
  asRecord,
  lineGlobalId,
  memoize,
  noCoordStation,
  pickNumber,
  pickPoint,
  pickString,
  stationGlobalId,
  wrapParseError,
  withFetch,
} from "./common.ts";
import { loadStationCoords, withStationCoords } from "./station-coords.ts";
import { lineEnds04, stationCoords04 } from "./data/dump-04.ts";
import { lineEnds08, stationCoords08 } from "./data/dump-08.ts";
import { polyline04 } from "./data/polyline-04.ts";
import { polyline08 } from "./data/polyline-08.ts";

/** 04/08 的离线站点坐标表与线路起终点表（由 scripts/build-data-from-dump.ts 生成） */
const COORD_TABLES: Partial<Record<"04" | "08", Map<string, { lng: number; lat: number }>>> = {
  "04": loadStationCoords(stationCoords04),
  "08": loadStationCoords(stationCoords08),
};
const LINE_END_TABLES: Partial<Record<"04" | "08", Record<string, { start: string; end: string }>>> = {
  "04": lineEnds04,
  "08": lineEnds08,
};
/** 高德驾车路径规划生成的线路走向（仅展示用，非真实公交轨迹） */
const POLYLINE_TABLES: Partial<Record<"04" | "08", Record<string, Array<[number, number]>>>> = {
  "04": polyline04,
  "08": polyline08,
};

const LINE_LIST_PATH = "WeiXin!goToLinePage.action";
const STATION_PATH = "WeiXin!getStation.action";
const BUS_LIST_PATH = "BusRefreshAction!getBusList.action";
/** 会话握手入口：必须先打它拿 JSESSIONID，goToLinePage 才返回完整线路列表页 */
const SESSION_PATH = "WeiXin.action";
const SESSION_TTL_SECONDS = 300;
/**
 * 04 的源站机器较慢（实测握手/列表单请求 7s+，偶发 15s 超时），
 * 这里放宽到 15s；不用 http 默认的 9s，否则夜间/高峰期容易误判为不可用。
 */
const HENGYU_TIMEOUT_MS = 15000;

/** SumComeTimeA 在独立主机（HANDOFF 11.3；04/08 主机不同） */
const SUM_COME_TIME_URL: Readonly<Record<string, string>> = {
  "04": "http://114.98.232.234:50004/SumComeTimeA",
  "08": "http://223.247.206.128:50004/SumComeTimeA",
};

/** 站点页里没有经纬度：point 用 0,0 + extra.noCoord（isValidPoint 会判无效，前端不出点） */
const LNG_KEYS = ["lon", "lng", "Lon", "Lng", "longitude"] as const;
const LAT_KEYS = ["lat", "Lat", "latitude"] as const;

interface LineRef {
  code: string;
  /** 列表页链接里的 lineName 参数（已解码，如 `901路` / `黄山学校-休宁5001`） */
  lineName: string;
  /** 展示名（列表卡片里的 `<span> 901路</span>`） */
  name: string;
  startStation?: string;
  endStation?: string;
  up: { first?: string; last?: string };
  down: { first?: string; last?: string };
}

interface RawStationCell {
  seq: number;
  name: string;
}

/** 方向映射：恒宇 direct/sxx 0→下行(1)，1→上行(0)；2 兼容性兜底为上行（另一套编号，页面未见） */
function hengyuDirectionFromDirect(value: number | undefined, fallback: Direction): Direction {
  if (value === 0) return 1;
  if (value === 1) return 0;
  if (value === 2) return 0;
  return fallback;
}

function withQuery(url: string, params: Record<string, string>): string {
  const search = new URLSearchParams(params).toString();
  return search === "" ? url : `${url}?${search}`;
}

/** 从 `...getStation.action?lineCode=901&lineName=901%E8%B7%AF` 取参数 */
function parseStationHref(href: string): { code: string; lineName: string } | null {
  const queryIndex = href.indexOf("?");
  if (queryIndex < 0) return null;
  const search = new URLSearchParams(href.slice(queryIndex + 1));
  const code = search.get("lineCode");
  const lineName = search.get("lineName");
  if (code === null || lineName === null) return null;
  const trimmedCode = code.trim();
  const trimmedName = lineName.trim();
  if (trimmedCode === "" || trimmedName === "") return null;
  return { code: trimmedCode, lineName: trimmedName };
}

/**
 * 从 lineName 里拆首末站（08 才有，如 `黄山学校-休宁5001`）。
 * 末尾常粘着线路编号（`休宁5001` / `牌头(6001)` / `广场6002(含夜班`），这里尽量剥掉，
 * 剥不干净也只影响展示文案，不影响线路 id / 站点数据。
 */
function splitStartEnd(lineName: string, code: string): { start?: string; end?: string } {
  const separator = lineName.indexOf("-");
  if (separator <= 0) return {};
  const rawStart = lineName.slice(0, separator);
  const rawEnd = lineName.slice(separator + 1);
  const clean = (raw: string, isEnd: boolean): string => {
    let value = normalizeWhitespace(decodeHtmlEntities(raw));
    if (isEnd) {
      // 去掉末尾的「(线路号)」或裸线路号
      value = value.replace(new RegExp(`[（(]\\s*${escapeRegExp(code)}\\s*[)）]\\s*$`), "").trim();
      value = value.replace(new RegExp(`${escapeRegExp(code)}\\s*$`), "").trim();
    }
    // 去掉线路号后可能留下不配对括号
    value = value.replace(/[（(]\s*$/, "").trim();
    value = value.replace(/^[）)]\s*/, "").trim();
    return value;
  };
  const start = clean(rawStart, false);
  const end = clean(rawEnd, true);
  const result: { start?: string; end?: string } = {};
  if (start !== "") result.start = start;
  if (end !== "") result.end = end;
  return result;
}

/** 解析线路列表页（goToLinePage 跟 302 后的 LinePageStyle.jsp） */
function parseLineList(html: string): LineRef[] {
  const source = stripBom(html);
  const lines: LineRef[] = [];
  const anchorRe = /<a\b[^>]*href="([^"]*WeiXin!getStation\.action[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(source)) !== null) {
    const href = decodeHtmlEntities(match[1] ?? "");
    const block = match[2] ?? "";
    const parsed = parseStationHref(href);
    if (!parsed) continue;

    const nameMatch = /<span\s+class="white"[^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const name = nameMatch ? htmlToText(nameMatch[1] ?? "") : parsed.lineName;
    const downText = /下行营运时间\s*[:：]\s*([^<]*)/.exec(block)?.[1] ?? "";
    const upText = /上行营运时间\s*[:：]\s*([^<]*)/.exec(block)?.[1] ?? "";
    const { start, end } = splitStartEnd(parsed.lineName, parsed.code);

    lines.push({
      code: parsed.code,
      lineName: parsed.lineName,
      name: name === "" ? parsed.lineName : name,
      ...(start !== undefined ? { startStation: start } : {}),
      ...(end !== undefined ? { endStation: end } : {}),
      up: parseTimeRange(upText),
      down: parseTimeRange(downText),
    });
  }
  return lines;
}

/**
 * 解析实时运行图页的两列站名。
 * 列 0 = 下行（getStationTime('0', seq)），列 1 = 上行（getStationTime('1', seq)）；
 * 04/08 实测两列站名几乎完全相同（源站方向站表同源，上行只是下行的副本），
 * 所以上行的真实站序要用 `resolveDirectionCells` 倒置。
 */
function parseStationColumns(html: string): { up: RawStationCell[]; down: RawStationCell[] } {
  const source = stripBom(html);
  const up: RawStationCell[] = [];
  const down: RawStationCell[] = [];
  const cellRe = /getStationTime\('([01])','(\d+)'\)">([\s\S]*?)<\/td>/g;
  let match: RegExpExecArray | null;
  while ((match = cellRe.exec(source)) !== null) {
    const column = match[1];
    const seq = Number.parseInt(match[2] ?? "", 10);
    const name = htmlToText(match[3] ?? "");
    if (!Number.isFinite(seq) || name === "") continue;
    (column === "1" ? up : down).push({ seq, name });
  }
  up.sort((a, b) => a.seq - b.seq);
  down.sort((a, b) => a.seq - b.seq);
  return { up, down };
}

/** 运行图页顶部的「上行/下行首末班时间」 */
function parsePageTimeRange(html: string, label: "上行" | "下行"): { first?: string; last?: string } {
  const re = new RegExp(`${label}首末班时间\\s*[:：]?\\s*([^<]*(?:<[^/][^>]*>[^<]*)*?)<`);
  const match = re.exec(html);
  if (!match) return {};
  return parseTimeRange(match[1] ?? "");
}

/**
 * 按方向取行驶顺序的站表。
 * - 下行(1) = xx 列原样（源站下行顺序）。
 * - 上行(0) = xx 列的倒序，重新编号 1..N；只有源站 sx 列确实是「xx 列倒序」时才直接用 sx 列
 *   （目前 04/08 全部线路的 sx 列都是副本，直接用会让上下行同序）。
 */
function resolveDirectionCells(
  columns: { up: RawStationCell[]; down: RawStationCell[] },
  direction: Direction,
): RawStationCell[] {
  if (direction === 1) return columns.down.length > 0 ? columns.down : columns.up;
  const upIsReversed =
    columns.up.length > 1 &&
    columns.down.length > 1 &&
    columns.up.map((cell) => cell.name).join("|") ===
      [...columns.down].map((cell) => cell.name).reverse().join("|");
  if (upIsReversed) return columns.up;
  const base = columns.up.length > 0 ? columns.up : columns.down;
  return [...base].reverse().map((cell, index) => ({ ...cell, seq: index + 1 }));
}

function createHengyuAdapter(config: AdapterConfig): BusAdapter {
  const company: CompanyId = config.company;
  const baseUrl = config.baseUrl;
  const fetchImpl: FetchLike | undefined = config.fetchImpl;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);
  const sumComeTimeUrl = SUM_COME_TIME_URL[company];
  if (!sumComeTimeUrl) throw new Error(`公司 ${company} 不是恒宇家族（04/08）`);

  async function loadLineRefs(ctx: AdapterContext): Promise<LineRef[]> {
    return memoize<LineRef[]>(ctx.cache, `${company}:lines`, { ttlSeconds: TTL.lines }, async () => {
      const url = joinUrl(baseUrl, LINE_LIST_PATH);
      // 必须先握手 + 跟随 302；不带 JSESSIONID 时源站只给通用页（没有 lineCode= 链接）
      const html = await requestWithSession(ctx, url, isLineListPage);
      const refs = parseLineList(html);
      if (refs.length === 0) {
        throw new UpstreamError({
          company,
          url,
          kind: "parse",
          message: "线路列表页解析出 0 条线路（会话/源站结构可能变化）",
        });
      }
      return refs;
    });
  }

  /** 完整线路列表页的标志：含 `WeiXin!getStation.action?lineCode=` 链接 */
  function isLineListPage(html: string): boolean {
    return /WeiXin!getStation\.action\?lineCode=/.test(html);
  }

  /** 实时运行图页的标志：含站点列（getStationTime 调用或 bus_stop_xx 表） */
  function isStationPage(html: string): boolean {
    return /getStationTime\('/.test(html) || /bus_stop_xx/.test(html);
  }

  /**
   * 取（并缓存）会话 Cookie。单飞：并发请求只握手一次；TTL 300s。
   * 显式 force 用于「会话失效后重握手」。
   */
  async function sessionCookie(ctx: AdapterContext, force = false): Promise<string> {
    return memoize<string>(
      ctx.cache,
      `hengyu:session:${company}`,
      { ttlSeconds: SESSION_TTL_SECONDS, ...(force ? { force: true } : {}) },
      () => handshake(ctx),
    );
  }

  /** GET WeiXin.action，从 Set-Cookie 里取 JSESSIONID */
  async function handshake(ctx: AdapterContext): Promise<string> {
    const url = joinUrl(baseUrl, SESSION_PATH);
    // retries=0：避免「超时 15s × 重试」把网关拖死；会话失效由 requestWithSession 统一重试一次
    const { response } = await requestText(ctx, company, url, {
      retries: 0,
      timeoutMs: HENGYU_TIMEOUT_MS,
    });
    const setCookie = response.headers?.get("set-cookie") ?? "";
    const match = /JSESSIONID=([^;,\s]+)/i.exec(setCookie);
    const sessionId = match?.[1];
    if (!sessionId) {
      throw new UpstreamError({
        company,
        url,
        kind: "schema",
        message: "WeiXin.action 未返回 JSESSIONID（没有会话就取不到完整线路列表）",
      });
    }
    return `JSESSIONID=${sessionId}`;
  }

  /**
   * 带会话的 GET。validate 返回 false 视为「返回了通用页=会话失效」：
   * 清会话缓存，重握手一次再试；两次都失败才抛错。
   */
  async function requestWithSession(
    ctx: AdapterContext,
    url: string,
    validate?: (text: string) => boolean,
  ): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const cookie = await sessionCookie(ctx, attempt > 0);
      try {
        const { text } = await requestText(ctx, company, url, {
          headers: { Cookie: cookie },
          redirect: "follow",
          retries: 0,
          timeoutMs: HENGYU_TIMEOUT_MS,
        });
        if (!validate || validate(text)) return text;
        // 会话失效：删缓存，下一轮 force 重握手
        await ctx.cache.delete(`hengyu:session:${company}`);
      } catch (cause) {
        if (attempt === 0 && cause instanceof UpstreamError && (cause.status === 401 || cause.status === 403)) {
          await ctx.cache.delete(`hengyu:session:${company}`);
          continue;
        }
        throw cause;
      }
    }
    throw new UpstreamError({
      company,
      url,
      kind: "parse",
      message: "带会话请求仍返回无效页面（会话失效或源站改版）",
    });
  }

  async function findLineRef(ctx: AdapterContext, code: string): Promise<LineRef> {
    const refs = await loadLineRefs(ctx);
    const found = refs.find((item) => item.code === code);
    if (!found) throw new NotFoundError("LINE_NOT_FOUND", `${company} 未找到线路 lineCode=${code}`);
    return found;
  }

  function buildSummaries(ref: LineRef): LineSummary[] {
    const ends = LINE_END_TABLES[company as "04" | "08"];
    return [0, 1].map((direction) => {
      const dir = direction as Direction;
      // 列表页常不写起终点（04 的 lineName 就是「6001路」）：优先 dump 生成的起终点表；
      // 某方向缺条目时用另一方向反推。表里的站名来自按行驶顺序解析的详情（上行已倒置）。
      const own = ends?.[`${company}:${ref.code}:${dir}`];
      const opposite = ends?.[`${company}:${ref.code}:${dir === 0 ? 1 : 0}`];
      const dumpEnds = own ?? (opposite ? { start: opposite.end, end: opposite.start } : undefined);
      // lineName 里的 A-B 是源站下行顺序（官方稿：下行 黄山市客运总站→歙县），
      // 上行的起点是它的终点，所以方向 0 取 endStation 起头
      const start = dumpEnds?.start ?? (dir === 0 ? ref.endStation : ref.startStation);
      const end = dumpEnds?.end ?? (dir === 0 ? ref.startStation : ref.endStation);
      const times = dir === 0 ? ref.up : ref.down;
      const summary: LineSummary = {
        id: lineGlobalId(company, ref.code, dir),
        company,
        nativeId: ref.code,
        code: ref.code,
        name: ref.name,
        direction: dir,
        realtime: true,
        extra: { lineName: ref.lineName },
      };
      if (start !== undefined) summary.startStation = start;
      if (end !== undefined) summary.endStation = end;
      if (times.first !== undefined) summary.firstTime = times.first;
      if (times.last !== undefined) summary.lastTime = times.last;
      return summary;
    });
  }

  /** 运行图页（含两列站名）按线路缓存：详情、车辆站序换算、到站预测共用 */
  function stationPage(ctx: AdapterContext, ref: LineRef): Promise<{ html: string; fetchedAt: string }> {
    return memoize<{ html: string; fetchedAt: string }>(
      ctx.cache,
      `${company}:station:${ref.code}`,
      { ttlSeconds: TTL.lineDetail },
      async () => {
        const url = withQuery(joinUrl(baseUrl, STATION_PATH), {
          lineCode: ref.code,
          lineName: ref.lineName,
        });
        const html = await requestWithSession(ctx, url, isStationPage);
        return { html, fetchedAt: isoTime(ctx.now()) };
      },
    );
  }

  /** 行驶顺序的站数（上行=倒置后的列），用于把源站站序换算成行驶顺序站序 */
  async function directionStationCount(ctx: AdapterContext, code: string, direction: Direction): Promise<number> {
    const ref = await findLineRef(ctx, code);
    const page = await stationPage(ctx, ref);
    return resolveDirectionCells(parseStationColumns(page.html), direction).length;
  }

  return {
    company,
    meta,

    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const c = withFetch(ctx, fetchImpl);
      const refs = await loadLineRefs(c);
      return refs.flatMap((ref) => buildSummaries(ref));
    },

    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const c = withFetch(ctx, fetchImpl);
      const ref = await findLineRef(c, nativeId);
      const cached = await stationPage(c, ref);

      const columns = parseStationColumns(cached.html);
      const cells = resolveDirectionCells(columns, direction);

      const coordTable = COORD_TABLES[company as "04" | "08"];
      const stations: StationInfo[] = cells.map((cell) =>
        withStationCoords(
          noCoordStation(company, `${ref.code}#${direction}#${cell.seq}`, cell.name, cell.seq),
          coordTable ?? new Map(),
        ),
      );

      const pageTimes = parsePageTimeRange(cached.html, direction === 0 ? "上行" : "下行");
      const fallbackTimes = direction === 0 ? ref.up : ref.down;
      const firstTime = pageTimes.first ?? fallbackTimes.first;
      const lastTime = pageTimes.last ?? fallbackTimes.last;
      // 起终点以实际站表为准（与详情/地图一致）；站表为空时退回列表页站名（下行顺序，上行取反）
      const startStation = stations[0]?.name ?? (direction === 0 ? ref.endStation : ref.startStation);
      const endStation =
        stations[stations.length - 1]?.name ?? (direction === 0 ? ref.startStation : ref.endStation);

      const detail: LineDetail = {
        id: lineGlobalId(company, ref.code, direction),
        company,
        nativeId: ref.code,
        code: ref.code,
        name: ref.name,
        direction,
        realtime: true,
        // 折线：用高德驾车路径规划离线生成（scripts/build-polylines.ts），仅展示线路走向
        polyline: (POLYLINE_TABLES[company as "04" | "08"]?.[`${company}:${ref.code}:${direction}`] ?? []).map(
          ([lng, lat]) => ({ lng, lat }),
        ),
        stations,
        fetchedAt: cached.fetchedAt,
        extra: { lineName: ref.lineName, noCoord: true },
      };
      if (startStation !== undefined) detail.startStation = startStation;
      if (endStation !== undefined) detail.endStation = endStation;
      if (firstTime !== undefined) detail.firstTime = firstTime;
      if (lastTime !== undefined) detail.lastTime = lastTime;
      return detail;
    },

    /**
     * 实时车辆：BusRefreshAction!getBusList?line=<lineCode> → JS 数组。
     * 夜间 `[]`/空串；白天已确认字段（fixtures/04/60_getbuslist_901_daytime.txt）：
     * `[{lineCode,lon,lat,sxx,cos,Speed,busCode,passStation,cph,showCPH,isTravel,lx,flag}]`
     * - passStation = 站序；Speed 是字符串；cph 实测为空串（不是车牌），故 plate 继续用 busCode
     * - 坐标 BD-09 → GCJ-02
     */
    async getVehicles(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<Vehicle[]> {
      const c = withFetch(ctx, fetchImpl);
      // 缓存「原始车辆数组」而不是按方向过滤后的结果：同一线路的上下行共用一次 getBusList
      const list = await memoize<unknown[]>(c.cache, 
        `${company}:buslist:${nativeId}`,
        { ttlSeconds: TTL.vehicles },
        async () => {
          const url = withQuery(joinUrl(baseUrl, BUS_LIST_PATH), { line: nativeId });
          const text = await requestWithSession(c, url);
          try {
            return parseJsArray(text);
          } catch (cause) {
            throw wrapParseError(company, url, "getBusList 返回无法解析", cause);
          }
        },
      );

      const capturedAt = isoTime(c.now());
      const lineId = lineGlobalId(company, nativeId, direction);
      // 源站 passStation 按 xx 列计数；上行站序是倒置后的，需要换算（0 = 未知，不换算）
      const upCount =
        direction === 0 ? await directionStationCount(c, nativeId, 0).catch(() => 0) : 0;
      const vehicles: Vehicle[] = [];
      for (const item of list) {
        const raw = asRecord(item);
        if (!raw) continue;
        const rawPoint = pickPoint(raw, LNG_KEYS, LAT_KEYS);
        if (!rawPoint) continue;
        // 百度坐标 → 高德
        const point: GeoPoint = bd09ToGcj02(rawPoint);
        const sxx = pickNumber(raw, ["sxx", "Sxx", "direct", "Direct"]);
        const vehicleDirection = hengyuDirectionFromDirect(sxx, direction);
        if (vehicleDirection !== direction) continue; // 只返回请求方向的车辆
        const id = pickString(raw, ["busCode", "BusCode", "busNo", "BusNo", "id", "Id"]) ?? "unknown";
        const stopIndex = pickNumber(raw, ["passStation", "PassStation", "SequeNum"]);
        const speed = pickNumber(raw, ["Speed", "speed"]);
        const vehicle: Vehicle = {
          id,
          company,
          lineId,
          plate: id, // cph 实测为空串，源站没给车牌；busCode 作为可读标识
          point,
          direction: vehicleDirection,
          capturedAt,
          extra: {
            raw,
            sxx,
            course: pickNumber(raw, ["cos", "Cos"]),
            isTravel: pickNumber(raw, ["isTravel", "IsTravel"]),
            // cph 实测为空串（源站没填车牌），原样保留空串而不是丢弃
            cph: raw.cph,
            lineCode: pickNumber(raw, ["lineCode"]),
          },
        };
        if (stopIndex !== undefined) {
          const reported = Math.trunc(stopIndex);
          vehicle.stopIndex =
            direction === 0 && upCount > 0 ? Math.min(upCount, Math.max(1, upCount + 1 - reported)) : reported;
        }
        if (speed !== undefined) vehicle.speed = speed;
        vehicles.push(vehicle);
      }
      return vehicles;
    },

    /**
     * 站点到站预测：SumComeTimeA（独立主机）→ JSONP `({"Bus":"","Time":""})`。
     * nativeId 是 `${lineCode}#${direction}#${seq}`（getLine 里生成），这里反解。
     * sxx：页面 getStationTime 对下行列表传 0、上行列表传 1 → sxx = direction===0 ? 1 : 0。
     */
    async getStationArrivals(stationNativeId: string, ctx: AdapterContext): Promise<{
      vehicles: Vehicle[];
      arrivals: Arrival[];
    }> {
      const c = withFetch(ctx, fetchImpl);
      const parts = stationNativeId.split("#");
      const code = parts[0];
      const directionRaw = parts[1];
      const seqRaw = parts[2];
      if (!code || directionRaw === undefined || seqRaw === undefined) {
        throw new BadRequestError(
          "BAD_STATION_ID",
          `恒宇站点 id 格式应为 \${lineCode}#\${direction}#\${seq}，收到：${stationNativeId}`,
        );
      }
      const direction: Direction = directionRaw === "0" ? 0 : 1;
      if (directionRaw !== "0" && directionRaw !== "1") {
        throw new BadRequestError("BAD_STATION_ID", `恒宇站点 id 方向非法：${stationNativeId}`);
      }
      const seq = Number.parseInt(seqRaw, 10);
      if (!Number.isFinite(seq) || seq < 1) {
        throw new BadRequestError("BAD_STATION_ID", `恒宇站点 id 站序非法：${stationNativeId}`);
      }
      // zd 是源站按 xx 列计数的站序；上行站序已倒置，查询前换算回源站序号
      let sourceSeq = seq;
      if (direction === 0) {
        const upCount = await directionStationCount(c, code, 0).catch(() => 0);
        if (upCount > 0) sourceSeq = Math.min(upCount, Math.max(1, upCount + 1 - seq));
      }

      const sxx = direction === 0 ? 1 : 0;
      const capturedAt = isoTime(c.now());
      const payload = await memoize<{ Bus?: string; Time?: string }>(c.cache, 
        `${company}:sumcome:${code}:${direction}:${seq}`,
        { ttlSeconds: TTL.arrivals },
        async () => {
          const url = withQuery(sumComeTimeUrl, { xl: code, sxx: String(sxx), zd: String(sourceSeq) });
          const text = await getText(c, company, url);
          try {
            return parseJsonp<{ Bus?: string; Time?: string }>(text);
          } catch (cause) {
            throw wrapParseError(company, url, "SumComeTimeA 返回无法解析", cause);
          }
        },
      );

      const bus = typeof payload.Bus === "string" ? payload.Bus.trim() : "";
      const time = typeof payload.Time === "string" ? payload.Time.trim() : "";
      if (bus === "" && time === "") return { vehicles: [], arrivals: [] };

      // 只写有值的字段（JSON 里不出现 undefined 空键）
      const arrival: Arrival = {
        company,
        lineId: lineGlobalId(company, code, direction),
        stationId: stationGlobalId(company, stationNativeId),
        direction,
        capturedAt,
        ...(time === "" ? {} : { etaText: time }),
        ...(bus === "" ? {} : { vehicleId: bus }),
      };
      return { vehicles: [], arrivals: [arrival] };
    },
  };
}

export { createHengyuAdapter };
