/**
 * GET /api/search —— 站点模糊搜索 + 线路名/别名本地匹配。
 *
 * 每家公司：searchStations(q)（stationSearch=false 的源跳过，如 04/08 恒宇）+
 * listLines() 的本地子串过滤；两类结果各最多 20 条。
 * company=all 时单家失败进 meta.partial，不拖垮整体；能力缺失不算失败。
 */

import { BadRequestError, TTL } from "@hsbus/core";
import type { CompanyMeta, LineSummary, SearchCompanyItem, SearchData, StationInfo } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { CACHE_KEYS } from "../cache.ts";
import type { RequestContext } from "../context.ts";
import {
  SEARCH_ITEM_LIMIT,
  isRefresh,
  matchLines,
  normalizeQuery,
  resolveCompanyScope,
} from "../params.ts";
import { mapError } from "../response.ts";
import type { PartialFailure, RouteResult } from "../types.ts";

interface CompanySearch {
  stations: StationInfo[];
  lines: LineSummary[];
}

interface CompanySearchResult {
  found: CompanySearch;
  cached: boolean;
}

async function loadCompanySearch(
  rc: RequestContext,
  meta: CompanyMeta,
  query: string,
  normalizedQuery: string,
  force: boolean,
): Promise<CompanySearchResult> {
  const adapter = requireAdapter(rc, meta);
  // 能力以适配器实例的 meta 为准（04/08 源站站点搜索不可用，只做线路名匹配）
  const supportsStationSearch = adapter.meta.supports.stationSearch && typeof adapter.searchStations === "function";
  const supportsLines = adapter.meta.supports.lines;

  const { value, cached } = await rc.memo(
    CACHE_KEYS.search(meta.id, query),
    { ttlSeconds: TTL.stationSearch, force },
    async (): Promise<CompanySearch> => {
      // 站点模糊搜索依赖源站能力；不支持时不算失败，只是没有站点结果
      let stations: StationInfo[] = [];
      if (supportsStationSearch) {
        stations = (await adapter.searchStations!(query, rc.adapterContext())).slice(0, SEARCH_ITEM_LIMIT);
      }
      // 线路名匹配在本地做：源站没有搜索接口也能用，且过滤规则统一
      let lines: LineSummary[] = [];
      if (supportsLines) {
        const cachedLines = await rc.memo(
          CACHE_KEYS.lines(meta.id),
          { ttlSeconds: TTL.lines, force },
          () => adapter.listLines(rc.adapterContext()),
        );
        lines = matchLines(cachedLines.value, normalizedQuery).slice(0, SEARCH_ITEM_LIMIT);
      }
      return { stations, lines };
    },
  );
  return { found: value, cached };
}

export async function handleSearch(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const query = params.get("q")?.trim() ?? "";
  if (query === "") {
    throw new BadRequestError("MISSING_QUERY", "缺少参数 q（站点名或线路关键词）");
  }
  const normalizedQuery = normalizeQuery(query);
  if (normalizedQuery === "") {
    // 纯空白/不可见字符：等同空查询
    throw new BadRequestError("MISSING_QUERY", "参数 q 不能是空白字符");
  }

  const scope = resolveCompanyScope(params.get("company"), rc.disabledCompanies);
  const force = isRefresh(params);

  if (!scope.all) {
    const meta = scope.companies[0]!;
    const { found, cached } = await loadCompanySearch(rc, meta, query, normalizedQuery, force);
    const data: SearchData = {
      query,
      items: [{ company: meta.id, short: meta.short, stations: found.stations, lines: found.lines }],
    };
    return { data, cached };
  }

  const settled = await Promise.allSettled(
    scope.companies.map(async (meta) => ({
      meta,
      result: await loadCompanySearch(rc, meta, query, normalizedQuery, force),
    })),
  );

  const items: SearchCompanyItem[] = [];
  const partial: PartialFailure[] = [];
  let allCached = settled.length > 0;

  settled.forEach((result, index) => {
    const fallbackMeta = scope.companies[index]!;
    if (result.status === "fulfilled") {
      const { meta, result: found } = result.value;
      items.push({
        company: meta.id,
        short: meta.short,
        stations: found.found.stations,
        lines: found.found.lines,
      });
      allCached = allCached && found.cached;
      return;
    }
    const { error } = mapError(result.reason);
    rc.logUpstreamError(result.reason, { company: fallbackMeta.id, route: "search" });
    items.push({ company: fallbackMeta.id, short: fallbackMeta.short, stations: [], lines: [], error });
    partial.push({ company: fallbackMeta.id, error });
    allCached = false;
  });

  const data: SearchData = { query, items };
  return { data, cached: allCached, partial };
}

