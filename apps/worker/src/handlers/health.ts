/**
 * GET /api/health —— 健康检查。
 *
 * 默认只回配置快照（不碰源站，毫秒级）；
 * ?deep=1 时并发对 6 家 live 源各做一次轻量调用（listLines），
 * 结果放在 data.probe（HealthData 的超集），单家 10s 超时、互不影响
 * （10s 而非 5s：07 源站偶发首次 7.98s、04 经代理 3.4~3.8s，5s/8s 在冷启动都会擦边）。
 */

import { UpstreamError } from "@hsbus/core";
import type { CompanyMeta } from "@hsbus/core";
import { requireAdapter } from "../adapters.ts";
import { liveVisibleCompanies, visibleCompanies } from "../company-view.ts";
import type { RequestContext } from "../context.ts";
import { withDeadline } from "../errors.ts";
import { mapError } from "../response.ts";
import type { HealthDataWithProbe, HealthProbe, RouteResult } from "../types.ts";

async function probeCompany(rc: RequestContext, meta: CompanyMeta): Promise<HealthProbe> {
  const startedAt = rc.now();
  // 独立 5s 预算：health 探测不能把整个请求拖到 12s 总超时
  const probeSignal = AbortSignal.timeout(rc.probeTimeoutMs);
  try {
    const adapter = requireAdapter(rc, meta);
    await withDeadline(
      adapter.listLines(rc.adapterContext({ signal: probeSignal })),
      probeSignal,
      `探测「${meta.short}」超时`,
    );
    return { company: meta.id, ok: true, latencyMs: Math.max(0, Math.round(rc.now() - startedAt)) };
  } catch (cause) {
    const { error } = mapError(cause);
    // 探测失败是运维需要的信息，写日志但不影响响应
    if (cause instanceof UpstreamError) {
      rc.logUpstreamError(cause, { company: meta.id, probe: true });
    } else {
      rc.log("probe_error", { company: meta.id, code: error.code, message: error.message });
    }
    return {
      company: meta.id,
      ok: false,
      latencyMs: Math.max(0, Math.round(rc.now() - startedAt)),
      error,
    };
  }
}

export async function handleHealth(rc: RequestContext, params: URLSearchParams): Promise<RouteResult> {
  const deep = params.get("deep") === "1" || params.get("deep") === "true";

  const data: HealthDataWithProbe = {
    name: "hsbus-api",
    version: rc.version,
    time: new Date(rc.now()).toISOString(),
    companies: visibleCompanies(rc).map((company) => ({
      id: company.id,
      short: company.short,
      status: company.status,
      family: company.family,
    })),
  };

  if (deep) {
    const probeTargets = liveVisibleCompanies(rc);
    data.probe = await Promise.all(probeTargets.map((company) => probeCompany(rc, company)));
  }
  return { data };
}
