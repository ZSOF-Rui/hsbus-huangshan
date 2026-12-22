/**
 * 4 个家族适配器共用的小工具。
 *
 * 集中处理三件容易各写各的事：
 * 1. 容错字段读取（实时接口白天字段未定，候选键多写几组，别一把 key 写死）
 * 2. 「无坐标站点」的统一表示（point={0,0} + extra.noCoord，见 noCoordStation）
 * 3. 归一化 id / 错误包装，避免每个 provider 重复拼 `${company}:...`
 */

import { directionOf } from "../adapter.ts";
import type { AdapterContext } from "../adapter.ts";
import type { TtlCache } from "../cache.ts";
import { parsePoint } from "../coord.ts";
import { UpstreamError } from "../errors.ts";
import type { FetchLike } from "../fetch-types.ts";
import type { Arrival, CompanyId, Direction, GeoPoint, StationInfo, Vehicle } from "../types.ts";

/**
 * 无坐标站点的统一表示（04/08 恒宇、05 休宁）：
 * point 用 {0,0}（`isValidPoint` 判为无效，前端跳过地图打点），
 * 并用 StationInfo.extra.noCoord 显式说明「不是坐标丢了，是源站本来就没有」。
 */

/** 用 config.fetchImpl 覆盖 ctx.fetch（单测注入假 fetch；线上直接透传） */
export function withFetch(ctx: AdapterContext, fetchImpl?: FetchLike): AdapterContext {
  if (!fetchImpl || ctx.fetch === fetchImpl) return ctx;
  return { ...ctx, fetch: fetchImpl };
}

export interface MemoOptions {
  ttlSeconds: number;
  /** 跳过已有缓存强制回源（token 失效重登、?refresh=1 用） */
  force?: boolean;
}

/**
 * 缓存 + 单飞（TTL 缓存契约 TtlCache 只暴露 get/set/delete，没有 memo；
 * memory 实现的 memo 在 cache.ts 的 MemoryTtlCache 上是类方法、不在接口上）。
 * 这里按 cache 实例做一份并发合并表，等价于 MemoryTtlCache.memo 的语义：
 * 同一 key 的并发 loader 只真正执行一次，loader 抛错不缓存。
 */
const inflightByCache = new WeakMap<TtlCache, Map<string, Promise<unknown>>>();

export function memoize<T>(
  cache: TtlCache,
  key: string,
  options: MemoOptions,
  loader: () => Promise<T>,
): Promise<T> {
  let inflight = inflightByCache.get(cache);
  if (!inflight) {
    inflight = new Map<string, Promise<unknown>>();
    inflightByCache.set(cache, inflight);
  }
  const pending = inflight;
  const run = async (): Promise<T> => {
    if (!options.force) {
      const cached = await cache.get<T>(key);
      if (cached !== undefined) return cached;
    }
    const running = pending.get(key);
    if (running) return running as Promise<T>;
    const task = (async () => {
      try {
        const value = await loader();
        await cache.set(key, value, options.ttlSeconds);
        return value;
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, task);
    return task;
  };
  return run();
}

/** 断言值是普通对象（排除 null / 数组 / 原始值） */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** 源站字段名大小写/别名不统一，按顺序取第一个存在且非 null 的值 */
export function pick<T>(record: Record<string, unknown>, keys: readonly string[]): T | undefined {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null) return value as T;
  }
  return undefined;
}

/** 取字符串字段（数字会被转成字符串，空白视为缺失） */
export function pickString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  const value = pick<unknown>(record, keys);
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/** 数字解析：兼容 number / "118.3" / " 29.7 "，非法返回 undefined */
export function parseNumberLike(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 取数字字段 */
export function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const parsed = parseNumberLike(record[key]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

/** 取坐标字段并校验（0,0 / 非数字 → null，调用方决定是否降级为无坐标） */
export function pickPoint(
  record: Record<string, unknown>,
  lngKeys: readonly string[],
  latKeys: readonly string[],
): GeoPoint | null {
  return parsePoint(pick<unknown>(record, lngKeys), pick<unknown>(record, latKeys));
}

/** 公司内全局线路 id：`${company}:${nativeId}:${direction}`（与 LineSummary.id 约定一致） */
export function lineGlobalId(company: CompanyId, nativeId: string, direction: Direction): string {
  return `${company}:${nativeId}:${direction}`;
}

/** 公司内全局站点 id：`${company}:${nativeId}`（与 StationInfo.id 约定一致） */
export function stationGlobalId(company: CompanyId, nativeId: string): string {
  return `${company}:${nativeId}`;
}

/** 有坐标站点 */
export function coordStation(
  company: CompanyId,
  nativeId: string,
  name: string,
  seq: number,
  point: GeoPoint,
): StationInfo {
  return { id: stationGlobalId(company, nativeId), nativeId, name, point, seq };
}

/**
 * 无坐标站点（04/08 恒宇、05 休宁）。
 * point 用 {0,0}：`isValidPoint` 会判为无效，前端据此不画点；extra.noCoord 再显式说明原因。
 */
export function noCoordStation(
  company: CompanyId,
  nativeId: string,
  name: string,
  seq: number,
): StationInfo {
  return {
    id: stationGlobalId(company, nativeId),
    nativeId,
    name,
    point: { lng: 0, lat: 0 },
    seq,
    extra: { noCoord: true },
  };
}

/** 断言源站返回的是数组，否则抛 schema 错误（源站偶尔返回对象错误体） */
export function expectArray<T>(company: CompanyId, url: string, value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  throw new UpstreamError({
    company,
    url,
    kind: "schema",
    message: "源站响应结构不符：期望数组",
  });
}

/** 解析错误 / 结构错误统一包装成 UpstreamError(kind=parse) */
export function wrapParseError(company: CompanyId, url: string, message: string, cause: unknown): UpstreamError {
  return new UpstreamError({
    company,
    url,
    kind: "parse",
    message: cause instanceof Error ? `${message}：${cause.message}` : message,
    cause,
  });
}

/** 秒级/毫秒级时间戳 → ISO；非数字返回 undefined（不编造时间） */
export function timestampToIso(value: unknown): string | undefined {
  const numeric = parseNumberLike(value);
  if (numeric === undefined) return undefined;
  // 10 位当秒，13 位当毫秒；其它量级直接按毫秒兜底
  const ms = numeric < 1e12 ? numeric * 1000 : numeric;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * 通用实时车辆容错映射。
 *
 * 01/02 的实时接口深夜都返回空数组，白天字段未知（HANDOFF 6.1 唯一待复验项）。
 * 这里按「最可能出现的字段名」做候选映射：命中哪个用哪个，全都不命中就丢进 extra.raw，
 * 保证白天复验时不用改代码即可先看到原始数据，再补精确映射。
 *
 * 坐标由调用方转换好传入（01/02 是 GCJ-02，04 是 BD-09→GCJ-02）。
 */
export function tolerantVehicle(input: {
  company: CompanyId;
  raw: Record<string, unknown>;
  point: GeoPoint | null;
  direction: Direction;
  lineId?: string;
  lineName?: string;
  capturedAt: string;
}): Vehicle | null {
  const { company, raw, point, direction, lineId, lineName, capturedAt } = input;
  if (!point) return null; // 没坐标的车辆地图画不出来，直接丢弃（原始数据仍在日志/源站可查）

  const id =
    pickString(raw, ["VehicleNo", "BusId", "VehicleId", "BusCode", "CarId", "Id", "id", "BusNo"]) ??
    pickString(raw, ["Plate", "CarNo", "VehicleLicence"]) ??
    "unknown";
  // VehicleLicence 是源站常用车牌字段（01 白天实测），优先于车辆编号
  const plate = pickString(raw, ["VehicleLicence", "Plate", "CarNo", "PlateNumber", "VehicleNo", "busCode"]);
  const speed = pickNumber(raw, ["Speed", "speed", "GpsSpeed"]);
  const stopIndex = pickNumber(raw, [
    "StopIndex",
    "StationIndex",
    "CurrentStationIndex",
    "SequeNum",
    "StationSeq",
    "CurrentStationSeq",
  ]);
  const recordedAt = timestampToIso(
    pick<unknown>(raw, ["UpdateTime", "GpsTime", "RecordTime", "Time", "LastTime", "UploadTime"]),
  );

  const vehicle: Vehicle = {
    id,
    company,
    point,
    direction,
    capturedAt,
    extra: { raw },
  };
  if (lineId !== undefined) vehicle.lineId = lineId;
  if (lineName !== undefined) vehicle.lineName = lineName;
  if (plate !== undefined) vehicle.plate = plate;
  if (speed !== undefined) vehicle.speed = speed;
  if (stopIndex !== undefined) vehicle.stopIndex = Math.trunc(stopIndex);
  if (recordedAt !== undefined) vehicle.recordedAt = recordedAt;
  return vehicle;
}

/**
 * 通用到站信息容错映射（同样面向「白天复验」）。
 * 01 的 RealVehicleList 前端只用了 DistanceByStations / DistanceByMinutes 两个字段（见 01 前端 chunk），
 * 其它字段按常见命名兜底。
 */
export function tolerantArrival(input: {
  company: CompanyId;
  raw: Record<string, unknown>;
  direction?: Direction;
  lineId?: string;
  lineName?: string;
  stationId?: string;
  stationName?: string;
  capturedAt: string;
}): Arrival {
  const { company, raw, direction, lineId, lineName, stationId, stationName, capturedAt } = input;

  const arrival: Arrival = { company, capturedAt };

  const vehicleId = pickString(raw, ["BusId", "VehicleId", "BusCode", "CarId", "Id", "CurrentBusId"]);
  if (vehicleId !== undefined) arrival.vehicleId = vehicleId;

  const plate = pickString(raw, ["Plate", "CarNo", "VehicleNo"]);
  if (plate !== undefined) arrival.plate = plate;

  if (direction !== undefined) arrival.direction = direction;
  if (lineId !== undefined) arrival.lineId = lineId;
  if (lineName !== undefined) arrival.lineName = lineName;
  if (stationId !== undefined) arrival.stationId = stationId;
  if (stationName !== undefined) arrival.stationName = stationName;

  // 01 前端用的是「还有几站」「还有几分钟」两个字段；其余源站可能的秒/米字段一并兜底
  const distanceByStations = pickNumber(raw, ["DistanceByStations", "StationCount", "RemainStations"]);
  const distanceByMinutes = pickNumber(raw, ["DistanceByMinutes", "ArriveMinutes", "RemainMinutes"]);
  const etaSeconds = pickNumber(raw, ["EtaSeconds", "ArriveSeconds", "RemainSeconds"]);
  const etaText = pickString(raw, ["EtaText", "ArriveText", "TimeText", "DistanceByTime"]);
  const distanceM = pickNumber(raw, ["Distance", "DistanceMeters", "DistanceM"]);
  const stopIndex = pickNumber(raw, ["StopIndex", "StationIndex", "SequeNum", "CurrentStationSeq"]);

  if (etaSeconds !== undefined) {
    arrival.etaSeconds = Math.trunc(etaSeconds);
  } else if (distanceByMinutes !== undefined) {
    arrival.etaSeconds = Math.round(distanceByMinutes * 60);
  }
  if (etaText !== undefined) {
    arrival.etaText = etaText;
  } else if (distanceByMinutes !== undefined) {
    arrival.etaText = `${distanceByMinutes}分钟`;
  } else if (distanceByStations !== undefined) {
    arrival.etaText = `${distanceByStations}站`;
  }
  if (distanceM !== undefined) arrival.distanceM = distanceM;
  if (stopIndex !== undefined) arrival.stopIndex = Math.trunc(stopIndex);

  return arrival;
}

/** 方向归一（复用 adapter.directionOf，避免三套 if） */
export function normalizeDirection(value: unknown, fallback: Direction = 0): Direction {
  return directionOf(value, fallback);
}
