/**
 * 云端可用性视图：
 * Cloudflare Workers 生产环境 fetch() 只支持标准端口（http→80 / https→443），
 * 04(:8048)、07(:280)、08(:50006)、09(:9443) 在 Workers 上必然失败。
 * 部署者可用 env `DISABLED_COMPANIES=04,07,08,09` 显式关闭这些源 —— 此时：
 *   1) registry 不为它们建适配器（请求直接 404 UNSUPPORTED，不会打上游）；
 *   2) /api/companies 与 /api/health 把它们显示成 unavailable + 原因（前端归入「不可用」组）。
 * 换到 Node 服务器部署时不要设这个变量（Node 没有端口限制）。
 */
import { COMPANIES, sortCompanies } from "@hsbus/core";
import type { CompanyId, CompanyMeta, SourceCapabilities } from "@hsbus/core";
import type { RequestContext } from "./context.ts";

export const DISABLED_REASON =
  "云端部署暂不可用：该数据源使用非标准端口，Cloudflare Workers 只支持 80/443（详见 set-2.md）；改用 Node 服务器即可恢复";

const NO_CAPABILITIES: SourceCapabilities = {
  lines: false,
  lineDetail: false,
  vehicles: false,
  arrivals: false,
  stationSearch: false,
};

/** 把 env 里的 `04,07,08` 解析成 CompanyId 集合（非法 id 忽略） */
export function parseDisabledCompanies(raw: string | undefined): Set<CompanyId> {
  const set = new Set<CompanyId>();
  if (!raw) return set;
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (COMPANIES.some((meta) => meta.id === id)) set.add(id as CompanyId);
  }
  return set;
}

/** /api/companies 与 /api/health 用的公司视图（被禁用的源显示为 unavailable + 原因） */
export function visibleCompanies(rc: RequestContext): CompanyMeta[] {
  const disabled = rc.disabledCompanies;
  if (disabled.size === 0) return sortCompanies(COMPANIES);
  return sortCompanies(
    COMPANIES.map((meta) =>
      disabled.has(meta.id)
        ? {
            ...meta,
            status: "unavailable" as const,
            reason: rc.disabledReason,
            baseUrl: undefined,
            supports: NO_CAPABILITIES,
          }
        : meta,
    ),
  );
}

/** 当前环境真正可用的 live 源（health deep 探测、聚合接口用） */
export function liveVisibleCompanies(rc: RequestContext): CompanyMeta[] {
  return visibleCompanies(rc).filter((meta) => meta.status === "live");
}
