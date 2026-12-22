/** GET /api/realtime —— 线路实时车辆。TTL 8s、max-age 5s；05 休宁没有车辆能力 → 501 */

import { TTL } from "@hsbus/core";
import type { RealtimeData } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { CACHE_KEYS } from "../cache.ts";
import type { RequestContext } from "../context.ts";
import { UnsupportedError } from "../errors.ts";
import { isRefresh, parseDirection, requireCompanyParam, requireNonEmptyParam } from "../params.ts";
import type { RouteResult } from "../types.ts";

export async function handleRealtime(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const meta = requireCompanyParam(params.get("company"));
  const lineId = requireNonEmptyParam(params, "lineId");
  const direction = parseDirection(params.get("direction"));
  const force = isRefresh(params);
  const adapter = requireAdapter(rc, meta);

  // 能力以适配器实例的 meta 为准（registry 注入与公司元数据解耦，测试可覆盖）
  if (!adapter.meta.supports.vehicles) {
    // 能力缺失属于「这个源不提供」，不是故障：501 UNSUPPORTED
    throw new UnsupportedError(501, `「${adapter.meta.short}」不提供实时车辆位置`);
  }

  const { value, cached } = await rc.memo(
    CACHE_KEYS.vehicles(meta.id, lineId, direction),
    { ttlSeconds: TTL.vehicles, force },
    () => adapter.getVehicles(lineId, direction, rc.adapterContext()),
  );

  const data: RealtimeData = {
    company: meta.id,
    lineId,
    direction,
    vehicles: value,
  };
  return { data, cached };
}
