/**
 * 05 休宁 —— ASP.NET MVC 服务端渲染 HTML（无 JSON 接口、无坐标）。
 *
 * 页面：
 * - `/Line/LineList?DomainId=1` 线路列表（45KB）：卡片里「上下行线路」+ 两段首末班/首末站
 * - `/Line/LineResult?LineName=<名或号>&IsUp=True|False` 线路详情（40KB，20s 自动刷新）
 *   站行 = `cell-1` 序 + `cell-5` 站名 + `cell-2/cell-4` 两个到站信息单元格（白天才有内容）
 * - `/StationPoint/StationList?stationName=<站名>` 站点查询：经过该站点的线路 + `cell-5` 到站信息
 *
 * 方向：IsUp=True → 0(上行)、IsUp=False → 1(下行)（fixture 05/lineresult_1.html 里
 * 「线路走向:上行」与 LineResult?...IsUp=True 对应，实测 2026-10-20 抓取）。
 *
 * 坐标：页面不输出经纬度 → point={0,0} + extra.noCoord=true（isValidPoint 会判无效）。
 * 能力位：vehicles=false → getVehicles 返回 []（不抛错，网关按能力位决定是否展示）。
 */

import { isoTime, joinUrl } from "../adapter.ts";
import type { AdapterConfig, AdapterContext, BusAdapter } from "../adapter.ts";
import { TTL } from "../cache.ts";
import { getCompanyMeta } from "../companies.ts";
import type { FetchLike } from "../fetch-types.ts";
import { getText } from "../http.ts";
import {
  decodeHtmlEntities,
  htmlToText,
  normalizePunctuation,
  normalizeWhitespace,
  parseTimeRange,
  stripBom,
} from "../text.ts";
import type {
  Arrival,
  CompanyId,
  Direction,
  LineDetail,
  LineSummary,
  StationInfo,
  Vehicle,
} from "../types.ts";
import { lineGlobalId, memoize, noCoordStation, stationGlobalId, withFetch } from "./common.ts";
import { withStationCoords, loadStationCoords } from "./station-coords.ts";
import { xiuningStationCoords } from "./data/xiuning-station-coords.ts";
import { polyline05 } from "./data/polyline-05.ts";

/**
 * 05 站点坐标表：页面没有经纬度，靠离线地理编码补（见 scripts/geocode-stations.ts）。
 * 为空时保持 point={0,0}+noCoord；有命中就换成真实 GCJ-02 坐标。
 */
const STATION_COORDS = loadStationCoords(xiuningStationCoords);

const LINE_LIST_PATH = "/Line/LineList";
const LINE_RESULT_PATH = "/Line/LineResult";
const STATION_LIST_PATH = "/StationPoint/StationList";

const DOMAIN_ID = "1";

interface LineCard {
  /** LineResult 的 LineName 参数（"1" / "黄山旅游专线"），即 nativeId */
  lineName: string;
  /** 展示名（"1路" / "206A"） */
  name: string;
  /** 方向 0 的首末班与首站（卡片第一段） */
  up: { first?: string; last?: string; station?: string };
  /** 方向 1 的首末班与首站（卡片第二段） */
  down: { first?: string; last?: string; station?: string };
}

interface StationLineRow {
  lineName: string;
  displayName: string;
  direction: Direction;
  /** 站点页/线路页 cell-2/cell-4/cell-5 的到站文案（白天才有） */
  arrivalText?: string;
}

interface DetailPage {
  name?: string;
  startStation?: string;
  endStation?: string;
  firstTime?: string;
  lastTime?: string;
  stations: StationInfo[];
}

interface StationPage {
  stationName?: string;
  lines: StationLineRow[];
}

/** 解析「07:15—17:35(齐云山)」→ 时间区间 + 首站名 */
function parseTimeWithStation(text: string): { first?: string; last?: string; station?: string } {
  const range = parseTimeRange(text);
  const stationMatch = /[（(]([^）)]*)[）)]\s*$/.exec(text);
  const station = stationMatch ? normalizeWhitespace(stationMatch[1] ?? "") : "";
  const result: { first?: string; last?: string; station?: string } = { ...range };
  if (station !== "") result.station = station;
  return result;
}

/** 线路列表页：每张卡片一个 `<a href="/Line/LineResult?...">`（IsUp=True 那条） */
function parseLineList(html: string): LineCard[] {
  const source = stripBom(html);
  const cards: LineCard[] = [];
  const anchorRe = /<a\b[^>]*href="\/Line\/LineResult\?LineName=([^"&]*)(?:&amp;|&)IsUp=True"[^>]*>([\s\S]*?)<\/a>/g;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(source)) !== null) {
    const rawName = decodeHtmlEntities(match[1] ?? "");
    const lineName = decodeURIComponentSafe(rawName);
    const block = match[2] ?? "";

    // 卡片左侧线路名：<span class="white" ...>（部分线路没有内层 <span>，直接是文本）
    const nameMatch = /<span\s+class="white"[^>]*>([\s\S]*?)<\/span>/i.exec(block);
    let name = nameMatch ? htmlToText(nameMatch[1] ?? "") : "";
    if (name === "") name = lineName;

    // 两段首末班文案（"上下行线路"那段没有时间，过滤掉）
    const timeTexts: string[] = [];
    const spanRe = /<span\s+class="databox-text[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
    let spanMatch: RegExpExecArray | null;
    while ((spanMatch = spanRe.exec(block)) !== null) {
      const text = htmlToText(spanMatch[1] ?? "");
      if (text === "" || text.includes("上下行线路")) continue;
      if (/\d{1,2}:\d{2}/.test(text)) timeTexts.push(text);
    }

    const up = parseTimeWithStation(timeTexts[0] ?? "");
    const down = parseTimeWithStation(timeTexts[1] ?? "");
    cards.push({ lineName, name, up, down });
  }
  return cards;
}

/** 线路详情页 */
function parseLineResult(html: string, nativeId: string, direction: Direction, company: CompanyId): DetailPage {
  const source = stripBom(html);

  const headerMatch = /<span\s+class="databox-header">([\s\S]*?)<\/span>/i.exec(source);
  const rawName = headerMatch ? htmlToText(headerMatch[1] ?? "") : "";
  const name = rawName === "" ? nativeId : rawName.replace(/\s+/g, "");

  // 方向:齐云山—黄山北站（全角/半角横线都可能）
  const directionTextMatch = /方向\s*[:：]\s*([\s\S]*?)<\/span>/.exec(source);
  let startStation: string | undefined;
  let endStation: string | undefined;
  if (directionTextMatch) {
    const text = normalizePunctuation(htmlToText(directionTextMatch[1] ?? ""));
    const parts = text.split("-");
    if (parts.length >= 2) {
      const start = normalizeWhitespace(parts[0] ?? "");
      const end = normalizeWhitespace(parts.slice(1).join("-"));
      if (start !== "") startStation = start;
      if (end !== "") endStation = end;
    }
  }

  const firstMatch = /首班时间\s*[:：]\s*(\d{1,2}:\d{2})/.exec(source);
  const lastMatch = /末班时间\s*[:：]\s*(\d{1,2}:\d{2})/.exec(source);
  const firstTime = firstMatch?.[1];
  const lastTime = lastMatch?.[1];

  const stations: StationInfo[] = [];
  const rowBlocks = source.split(/<div\s+class="databox-row row-1/).slice(1);
  for (const block of rowBlocks) {
    const seqMatch = /<span\s+class="badge[^"]*">(\d+)<\/span>/.exec(block);
    const nameMatch = /<a\s+href="\/StationPoint\/StationList\?stationName=[^"]*">([\s\S]*?)<\/a>/.exec(block);
    if (!seqMatch || !nameMatch) continue;
    const seq = Number.parseInt(seqMatch[1] ?? "", 10);
    const stationName = htmlToText(nameMatch[1] ?? "");
    if (!Number.isFinite(seq) || stationName === "") continue;

    // cell-2 / cell-4 是到站信息（白天才有；见 fixtures/05/60_lineresult_1_daytime.html）：
    // cell-2 形如「1 辆车 <img>」→ vehicleCount；cell-4 是车牌文本（如 D07688D）→ plate。
    const cell2 = htmlToText(/<div\s+class="databox-cell cell-2">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "");
    const cell4 = htmlToText(/<div\s+class="databox-cell cell-4">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "");
    const station = noCoordStation(company, `${nativeId}#${direction}#${seq}`, stationName, seq);
    if (cell2 !== "" || cell4 !== "") {
      const countMatch = /(\d+)\s*辆车/.exec(cell2);
      const vehicleCount = countMatch?.[1] === undefined ? undefined : Number.parseInt(countMatch[1], 10);
      station.extra = {
        ...station.extra,
        ...(vehicleCount !== undefined && Number.isFinite(vehicleCount) ? { vehicleCount } : {}),
        ...(cell4 !== "" ? { plate: cell4 } : {}),
        // 保留原始文案，方便白天页面改版时排障
        ...(cell2 !== "" ? { cell2Text: cell2 } : {}),
        ...(cell4 !== "" ? { cell4Text: cell4 } : {}),
      };
    }
    stations.push(withStationCoords(station, STATION_COORDS));
  }

  const page: DetailPage = { name, stations };
  if (startStation !== undefined) page.startStation = startStation;
  if (endStation !== undefined) page.endStation = endStation;
  if (firstTime !== undefined) page.firstTime = firstTime;
  if (lastTime !== undefined) page.lastTime = lastTime;
  return page;
}

/** 站点查询页：经过【X】站点的线路有 + 每行 cell-5 到站文案 */
function parseStationList(html: string): StationPage {
  const source = stripBom(html);
  const headerMatch = /经过【([^】]*)】站点/.exec(source);
  const stationName = headerMatch ? normalizeWhitespace(stripTagsLite(headerMatch[1] ?? "")) : undefined;

  const lines: StationLineRow[] = [];
  const rowBlocks = source.split(/<div\s+class="databox-row row-1/).slice(1);
  for (const block of rowBlocks) {
    const anchor = /<a\s+href="\/Line\/LineResult\?LineName=([^"&]*)(?:&amp;|&)IsUp=(True|False)"[^>]*>([\s\S]*?)<\/a>/.exec(
      block,
    );
    if (!anchor) continue;
    const rawName = decodeURIComponentSafe(decodeHtmlEntities(anchor[1] ?? ""));
    const direction: Direction = anchor[2] === "False" ? 1 : 0;
    const displayName = htmlToText(anchor[3] ?? "");
    const cell5 = htmlToText(/<div\s+class="databox-cell cell-5">([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "");
    const row: StationLineRow = { lineName: rawName, displayName, direction };
    if (cell5 !== "") row.arrivalText = cell5;
    lines.push(row);
  }

  const page: StationPage = { lines };
  if (stationName !== undefined && stationName !== "") page.stationName = stationName;
  return page;
}

/** 站点页标题里的站名可能有标签，简单去标签保留文本（不引入额外依赖） */
function stripTagsLite(input: string): string {
  return input.replace(/<[^>]*>/g, " ");
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function createXiuning05Adapter(config: AdapterConfig): BusAdapter {
  const company: CompanyId = config.company;
  const baseUrl = config.baseUrl;
  const fetchImpl: FetchLike | undefined = config.fetchImpl;
  const meta = getCompanyMeta(company);
  if (!meta) throw new Error(`未找到公司元数据: ${company}`);

  async function loadLineCards(ctx: AdapterContext): Promise<LineCard[]> {
    return memoize<LineCard[]>(ctx.cache, `${company}:lines`, { ttlSeconds: TTL.lines }, async () => {
      const url = `${joinUrl(baseUrl, LINE_LIST_PATH)}?DomainId=${DOMAIN_ID}`;
      const html = await getText(ctx, company, url);
      return parseLineList(html);
    });
  }

  async function loadStationPage(
    ctx: AdapterContext,
    stationName: string,
    ttlSeconds: number,
    cacheSuffix: string,
  ): Promise<StationPage> {
    return memoize<StationPage>(ctx.cache, 
      `${company}:station:${cacheSuffix}:${stationName}`,
      { ttlSeconds },
      async () => {
        const url = `${joinUrl(baseUrl, STATION_LIST_PATH)}?stationName=${encodeURIComponent(stationName)}`;
        const html = await getText(ctx, company, url);
        return parseStationList(html);
      },
    );
  }

  function buildSummary(card: LineCard, direction: Direction): LineSummary {
    const upStart = card.up.station;
    const downStart = card.down.station;
    const startStation = direction === 0 ? upStart : downStart;
    const endStation = direction === 0 ? downStart : upStart;
    const times = direction === 0 ? card.up : card.down;
    const summary: LineSummary = {
      id: lineGlobalId(company, card.lineName, direction),
      company,
      nativeId: card.lineName,
      name: card.name,
      direction,
      realtime: false, // 线路详情页靠整页 20s 刷新；没有独立车辆接口
    };
    if (startStation !== undefined) summary.startStation = startStation;
    if (endStation !== undefined) summary.endStation = endStation;
    if (times.first !== undefined) summary.firstTime = times.first;
    if (times.last !== undefined) summary.lastTime = times.last;
    return summary;
  }

  return {
    company,
    meta,

    async listLines(ctx: AdapterContext): Promise<LineSummary[]> {
      const c = withFetch(ctx, fetchImpl);
      const cards = await loadLineCards(c);
      return cards.flatMap((card) => [buildSummary(card, 0), buildSummary(card, 1)]);
    },

    async getLine(nativeId: string, direction: Direction, ctx: AdapterContext): Promise<LineDetail> {
      const c = withFetch(ctx, fetchImpl);
      const cached = await memoize<{ page: DetailPage; fetchedAt: string }>(c.cache, 
        `${company}:line:${nativeId}:${direction}`,
        { ttlSeconds: TTL.lineDetail },
        async () => {
          const url = `${joinUrl(baseUrl, LINE_RESULT_PATH)}?LineName=${encodeURIComponent(nativeId)}&IsUp=${
            direction === 0 ? "True" : "False"
          }`;
          const html = await getText(c, company, url);
          return { page: parseLineResult(html, nativeId, direction, company), fetchedAt: isoTime(c.now()) };
        },
      );

      const page = cached.page;
      const summary: LineSummary = {
        id: lineGlobalId(company, nativeId, direction),
        company,
        nativeId,
        name: page.name ?? nativeId,
        direction,
        realtime: false,
        extra: { noCoord: true },
      };
      if (page.startStation !== undefined) summary.startStation = page.startStation;
      if (page.endStation !== undefined) summary.endStation = page.endStation;
      if (page.firstTime !== undefined) summary.firstTime = page.firstTime;
      if (page.lastTime !== undefined) summary.lastTime = page.lastTime;

      return {
        ...summary,
        // 折线来自高德驾车路径规划离线生成（scripts/build-polylines.ts），仅展示线路走向
        polyline: (polyline05[`${company}:${nativeId}:${direction}`] ?? []).map(([lng, lat]) => ({ lng, lat })),
        stations: page.stations,
        fetchedAt: cached.fetchedAt,
      };
    },

    /** 05 无车辆位置接口（能力位 vehicles=false）：返回空数组，不抛错 */
    async getVehicles(): Promise<Vehicle[]> {
      return [];
    },

    /** 站点名搜索：源站只支持按站名精确查询，返回 0/1 个站点 */
    async searchStations(query: string, ctx: AdapterContext): Promise<StationInfo[]> {
      const c = withFetch(ctx, fetchImpl);
      const keyword = query.trim();
      if (keyword === "") return [];
      const page = await loadStationPage(c, keyword, TTL.stationSearch, "search");
      if (page.stationName === undefined) return [];
      return [withStationCoords(noCoordStation(company, page.stationName, page.stationName, 1), STATION_COORDS)];
    },

    /**
     * 站点到站：StationList 页面每行是一条经过该站的线路，
     * cell-5 白天会显示「还有 X 分钟 / 即将到站」之类文案；深夜为空 → 只返回线路信息、无 eta。
     */
    async getStationArrivals(stationNativeId: string, ctx: AdapterContext): Promise<{
      vehicles: Vehicle[];
      arrivals: Arrival[];
    }> {
      const c = withFetch(ctx, fetchImpl);
      const page = await loadStationPage(c, stationNativeId, TTL.arrivals, "arrivals");
      const stationName = page.stationName ?? stationNativeId;
      const capturedAt = isoTime(c.now());

      const arrivals: Arrival[] = page.lines.map((row) => {
        const arrival: Arrival = {
          company,
          lineId: lineGlobalId(company, row.lineName, row.direction),
          lineName: row.displayName,
          stationId: stationGlobalId(company, stationNativeId),
          stationName,
          direction: row.direction,
          capturedAt,
        };
        if (row.arrivalText !== undefined) arrival.etaText = row.arrivalText;
        return arrival;
      });
      return { vehicles: [], arrivals };
    },
  };
}

export { createXiuning05Adapter };
