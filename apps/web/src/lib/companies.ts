/**
 * 公司元数据与主题色。
 *
 * 9 家元数据（03/06 的不可用原因；07 祁门 2026-10-21 恢复、09 黄山区新接入）来自 @hsbus/core 的 companies.ts —— 项目内唯一事实来源。
 * 注意：因为 `@hsbus/core` 根入口会连带 providers（适配器实现），前端不能从根路径 import，
 * 而 core 的 package.json 又没暴露 `./companies` 子路径，所以这里用相对路径直接引源码模块。
 * 该模块只依赖 types（type-only），不会把适配器代码打进前端 bundle。
 */
import {
  COMPANIES,
  COMPANY_ORDER,
  getCompanyMeta,
  sortCompanies,
} from "../../../../packages/core/src/companies.ts";
import type { CompanyId, CompanyMeta } from "@hsbus/core/types";

export { COMPANIES, COMPANY_ORDER, getCompanyMeta, sortCompanies };
export type { CompanyMeta };

/** 公司主题色：Tab、线路卡片、地图标记统一取色 */
export const COMPANY_COLORS: Record<CompanyId, string> = {
  "01": "#1f6feb", // 屯溪城区 · 蓝
  "02": "#0e9f6e", // 徽州区 · 绿
  "03": "#9ca3af", // 歙县城市 · 不可用灰
  "04": "#d97706", // 歙县杭徽 · 琥珀
  "05": "#7c3aed", // 休宁 · 紫
  "06": "#9ca3af", // 黟县 · 不可用灰
  "07": "#0891b2", // 祁门 · 青
  "08": "#db2777", // 城际 · 玫红
  "09": "#b45309", // 黄山区 · 橙
};

export function companyColor(id: string): string {
  return COMPANY_COLORS[id as CompanyId] ?? "#64748b";
}

/** 首页 Tab 顺序（COMPANY_ORDER）：屯溪 → 徽州区 → 歙县杭徽 → 休宁 → 祁门 → 城际 → 黄山区 */
export const LIVE_COMPANY_TABS: readonly CompanyMeta[] = COMPANY_ORDER.map((id) =>
  getCompanyMeta(id),
).filter((meta): meta is CompanyMeta => meta !== undefined);

/** 03/06：源站平台侧不可达，归入「源站不可用」面板（不是聚合站漏数据，也不代表公司已停运） */
export const CLOSED_COMPANIES: readonly CompanyMeta[] = COMPANIES.filter(
  (meta) => meta.status === "unavailable",
);

/** 状态文案：live=可用，其余=不可用 */
export function statusLabel(meta: CompanyMeta): string {
  return meta.status === "live" ? "可用" : "不可用";
}

/** 平台家族中文名（关于页/不可用面板用） */
export function familyLabel(family: string): string {
  switch (family) {
    case "uni-app":
      return "uni-app · api-gateway SaaS";
    case "dadao":
      return "大道掌上公交";
    case "hengyu":
      return "恒宇电子 LineServer";
    case "xiuning-mvc":
      return "ASP.NET MVC（服务端渲染）";
    case "tiamaes-waitbus":
      return "天迈 tiamaes waitbus";
    case "guolang":
      return "国朗 / 畅行";
    case "diiing":
      return "diiing 小程序 SaaS";
    case "unknown":
      return "未探明（无公开入口）";
    default:
      return family;
  }
}
