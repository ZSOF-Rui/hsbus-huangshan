/** GET /api/companies —— 9 家公司元数据（含不可用原因；云端被禁用的源显示为 unavailable） */

import type { CompaniesData } from "@hsbus/core";
import { visibleCompanies } from "../company-view.ts";
import type { RequestContext } from "../context.ts";
import type { RouteResult } from "../types.ts";

export async function handleCompanies(rc: RequestContext): Promise<RouteResult> {
  const data: CompaniesData = { companies: visibleCompanies(rc) };
  return { data };
}
