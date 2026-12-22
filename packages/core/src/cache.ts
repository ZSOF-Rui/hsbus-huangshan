/**
 * 极简 TTL 缓存 + 单飞（single-flight）合并。
 *
 * Workers 每个 isolate 各有一份内存缓存；跨 isolate 靠 HTTP Cache-Control + 源站自身缓存，
 * 不做 KV（本项目是个人查询站，量级不需要，也避免额外复杂度）。
 */

export interface TtlCache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface MemoOptions {
  /** 缓存秒数 */
  ttlSeconds: number;
  /** 是否跳过已有缓存直接重算（?refresh=1） */
  force?: boolean;
}

export class MemoryTtlCache implements TtlCache {
  private readonly store = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(options: { now?: () => number; maxEntries?: number } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxEntries = options.maxEntries ?? 2000;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    if (this.store.size >= this.maxEntries) this.evictExpired();
    this.store.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  /**
   * 缓存 + 并发合并：同一 key 并发请求只真正回源一次。
   * 注意：loader 抛错不缓存。
   */
  async memo<T>(key: string, options: MemoOptions, loader: () => Promise<T>): Promise<T> {
    if (!options.force) {
      const cached = await this.get<T>(key);
      if (cached !== undefined) return cached;
    }
    const running = this.inflight.get(key);
    if (running) return running as Promise<T>;

    const task = (async () => {
      try {
        const value = await loader();
        await this.set(key, value, options.ttlSeconds);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, task);
    return task;
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [key, hit] of this.store) {
      if (hit.expiresAt <= now) this.store.delete(key);
    }
    // 仍然超限：删最早过期的 10%（Map 保序=插入序）
    if (this.store.size >= this.maxEntries) {
      let drop = Math.ceil(this.maxEntries / 10);
      for (const key of this.store.keys()) {
        this.store.delete(key);
        if (--drop <= 0) break;
      }
    }
  }
}

/** 测试/无缓存场景 */
export class NullCache implements TtlCache {
  async get<T>(_key: string): Promise<T | undefined> {
    return undefined;
  }
  async set<T>(_key: string, _value: T, _ttlSeconds: number): Promise<void> {}
  async delete(_key: string): Promise<void> {}
}

/** 缓存 TTL 统一常量（秒）。实时类偏保守，避免给源站压力。 */
export const TTL = {
  /** 静态线路表（变一次能忍一小时） */
  lines: 3600,
  /** 线路详情（站点/轨迹） */
  lineDetail: 3600,
  /** 实时车辆：04/08 源站自己 10s 轮询，我们取 8s */
  vehicles: 8,
  /** 到站预测 */
  arrivals: 15,
  /** 站点模糊搜索 */
  stationSearch: 300,
  /** 登录 token（10 分钟，提前到期由适配器判断） */
  token: 600,
} as const;
