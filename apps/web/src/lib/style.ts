/** 内联 CSS 变量样式：给每个公司挂 --company-color，CSS 里统一取色 */
import type { CSSProperties } from "react";
import { companyColor } from "./companies.ts";

export type CSSVars = CSSProperties & Record<`--${string}`, string | number | undefined>;

export function companyThemeStyle(companyId: string): CSSVars {
  return { "--company-color": companyColor(companyId) };
}
