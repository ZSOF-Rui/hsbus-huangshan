/** 从 registry 取适配器；被部署环境禁用或缺适配器 → 501（不是 500），并说明原因 */
import type { BusAdapter, CompanyMeta } from "@hsbus/core";
import type { RequestContext } from "./context.ts";
import { UnsupportedError } from "./errors.ts";

export function requireAdapter(rc: RequestContext, meta: CompanyMeta): BusAdapter {
  if (rc.disabledCompanies.has(meta.id)) {
    throw new UnsupportedError(
      501,
      `「${meta.short}」在当前部署中已禁用：该源使用非标准端口，Cloudflare Workers 只支持 80/443；改用 Node 服务器部署即可恢复（见 set-2.md）`,
    );
  }
  const adapter = rc.registry.get(meta.id);
  if (!adapter) {
    throw new UnsupportedError(501, `「${meta.short}」暂无可用的数据适配器`);
  }
  return adapter;
}
