/**
 * 公司线路列表的客户端缓存：同一公司在 5 分钟内不重复请求网关。
 * （网关侧也有缓存，但前端缓存能省掉往返，切 Tab 秒开。）
 */
import type { CompanyId } from "@hsbus/core/types";
import type { CompanyLinesItem } from "@hsbus/core/api";
import { getCompanyLines } from "../api.ts";

const CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  item: CompanyLinesItem;
  fetchedAt: number;
}

const cache = new Map<CompanyId, CacheEntry>();

export interface CompanyLinesSnapshot {
  item: CompanyLinesItem;
  fetchedAt: number;
  /** 是否来自前端缓存（5 分钟内） */
  cached: boolean;
}

export async function loadCompanyLines(
  company: CompanyId,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<CompanyLinesSnapshot> {
  const hit = cache.get(company);
  if (!options.force && hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return { item: hit.item, fetchedAt: hit.fetchedAt, cached: true };
  }
  const { item, meta } = await getCompanyLines(company, options.signal);
  const parsed = Date.parse(meta.fetchedAt);
  const fetchedAt = Number.isNaN(parsed) ? Date.now() : parsed;
  cache.set(company, { item, fetchedAt });
  return { item, fetchedAt, cached: false };
}
