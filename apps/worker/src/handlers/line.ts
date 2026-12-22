/** GET /api/line —— 线路详情（站点 + 轨迹）。缺参 400，未知/停运公司 404，上游错误 502/504 */

import { TTL } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { CACHE_KEYS } from "../cache.ts";
import type { RequestContext } from "../context.ts";
import { isRefresh, parseDirection, requireCompanyParam, requireNonEmptyParam } from "../params.ts";
import type { RouteResult } from "../types.ts";

export async function handleLine(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const meta = requireCompanyParam(params.get("company"));
  const lineId = requireNonEmptyParam(params, "lineId");
  const direction = parseDirection(params.get("direction"));
  const force = isRefresh(params);
  const adapter = requireAdapter(rc, meta);

  const { value, cached } = await rc.memo(
    CACHE_KEYS.line(meta.id, lineId, direction),
    { ttlSeconds: TTL.lineDetail, force },
    () => adapter.getLine(lineId, direction, rc.adapterContext()),
  );
  return { data: value, cached };
}
