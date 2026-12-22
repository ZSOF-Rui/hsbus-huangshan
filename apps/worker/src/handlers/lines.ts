/** GET /api/lines —— 线路列表；company=all 时并发 5 家，单家失败只进 meta.partial */

import { TTL } from "@hsbus/core";
import type { CompanyLinesItem, CompanyMeta, LinesData, LineSummary } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { CACHE_KEYS } from "../cache.ts";
import type { RequestContext } from "../context.ts";
import { UnsupportedError } from "../errors.ts";
import {
  isRefresh,
  matchLines,
  normalizeQuery,
  resolveCompanyScope,
} from "../params.ts";
import { mapError } from "../response.ts";
import type { PartialFailure, RouteResult } from "../types.ts";

interface CompanyLines {
  lines: LineSummary[];
  cached: boolean;
}

async function loadCompanyLines(
  rc: RequestContext,
  meta: CompanyMeta,
  force: boolean,
): Promise<CompanyLines> {
  const adapter = requireAdapter(rc, meta);
  // 能力以适配器实例的 meta 为准，便于测试注入不同能力
  if (!adapter.meta.supports.lines) {
    throw new UnsupportedError(501, `「${adapter.meta.short}」不提供线路列表`);
  }
  const { value, cached } = await rc.memo(
    CACHE_KEYS.lines(meta.id),
    { ttlSeconds: TTL.lines, force },
    () => adapter.listLines(rc.adapterContext()),
  );
  return { lines: value, cached };
}

export async function handleLines(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const scope = resolveCompanyScope(params.get("company"), rc.disabledCompanies);
  const normalizedQuery = normalizeQuery(params.get("q"));
  const force = isRefresh(params);

  // 单家：要求全量成功，失败直接映射 502/504（partial 只对聚合有意义）
  if (!scope.all) {
    const meta = scope.companies[0]!;
    const { lines, cached } = await loadCompanyLines(rc, meta, force);
    const filtered = matchLines(lines, normalizedQuery);
    const data: LinesData = {
      items: [{ company: meta.id, short: meta.short, lines: filtered }],
      totalLines: filtered.length,
    };
    return { data, cached };
  }

  const settled = await Promise.allSettled(
    scope.companies.map(async (meta) => ({ meta, loaded: await loadCompanyLines(rc, meta, force) })),
  );

  const items: CompanyLinesItem[] = [];
  const partial: PartialFailure[] = [];
  let allCached = settled.length > 0;

  settled.forEach((result, index) => {
    const fallbackMeta = scope.companies[index]!;
    if (result.status === "fulfilled") {
      const { meta, loaded } = result.value;
      items.push({ company: meta.id, short: meta.short, lines: matchLines(loaded.lines, normalizedQuery) });
      allCached = allCached && loaded.cached;
      return;
    }
    // 单家失败不拖垮整次聚合：转成 partial + 该 item 的 error
    const { error } = mapError(result.reason);
    rc.logUpstreamError(result.reason, { company: fallbackMeta.id });
    items.push({ company: fallbackMeta.id, short: fallbackMeta.short, lines: [], error });
    partial.push({ company: fallbackMeta.id, error });
    allCached = false;
  });

  const data: LinesData = {
    items,
    totalLines: items.reduce((total, item) => total + item.lines.length, 0),
  };
  return { data, cached: allCached, partial };
}

