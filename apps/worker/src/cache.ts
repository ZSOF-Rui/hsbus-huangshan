/**
 * 缓存 key 约定 + 单飞加载器。
 *
 * key 格式是全项目约定（前端/运维排查时按 key 定位数据），不要随手改：
 *   lines:${company}
 *   line:${company}:${lineId}:${direction}
 *   veh:${company}:${lineId}:${direction}
 *   station:${company}:${stationId ?? stationName}
 *   search:${company}:${q}
 */

import type { CompanyId, Direction, TtlCache } from "@hsbus/core";

export const CACHE_KEYS = {
  lines: (company: CompanyId): string => `lines:${company}`,
  line: (company: CompanyId, lineId: string, direction: Direction): string =>
    `line:${company}:${lineId}:${direction}`,
  vehicles: (company: CompanyId, lineId: string, direction: Direction): string =>
    `veh:${company}:${lineId}:${direction}`,
  station: (company: CompanyId, stationIdOrName: string): string => `station:${company}:${stationIdOrName}`,
  search: (company: CompanyId, query: string): string => `search:${company}:${query}`,
} as const;

export interface LoadOptions {
  ttlSeconds: number;
  /** ?refresh=1：跳过已有缓存直接回源 */
  force?: boolean;
}

export interface LoadResult<T> {
  value: T;
  /** 是否命中缓存（用于 meta.cached） */
  cached: boolean;
}

export type MemoLoader = <T>(key: string, options: LoadOptions, loader: () => Promise<T>) => Promise<LoadResult<T>>;

interface MemoCapable {
  memo?: <T>(key: string, options: LoadOptions, loader: () => Promise<T>) => Promise<T>;
}

/**
 * 用注入的 TtlCache 做「缓存 + 单飞」。
 *
 * - 默认 MemoryTtlCache 自带 memo()，直接借用（并发同 key 只回源一次）；
 * - 若测试注入的是只有 get/set/delete 的 TtlCache（如 NullCache），
 *   这里用同一条链上的 inflight Map 兜底，保证行为一致。
 * - loader 抛错不缓存（错误不应掩盖下一次真实请求）。
 */
export function createMemoLoader(cache: TtlCache): MemoLoader {
  const inflight = new Map<string, Promise<unknown>>();
  const native = cache as TtlCache & MemoCapable;

  return async function memo<T>(
    key: string,
    options: LoadOptions,
    loader: () => Promise<T>,
  ): Promise<LoadResult<T>> {
    if (!options.force) {
      const hit = await cache.get<T>(key);
      // 用 undefined 表示未命中：本项目缓存值都是对象/数组，不会存 undefined
      if (hit !== undefined) return { value: hit, cached: true };
    }

    if (typeof native.memo === "function") {
      const value = await native.memo<T>(key, options, loader);
      return { value, cached: false };
    }

    const running = inflight.get(key);
    if (running) return { value: (await running) as T, cached: false };

    const task = (async () => {
      const value = await loader();
      await cache.set(key, value, options.ttlSeconds);
      return value;
    })();
    inflight.set(key, task);
    try {
      return { value: (await task) as T, cached: false };
    } finally {
      inflight.delete(key);
    }
  };
}
