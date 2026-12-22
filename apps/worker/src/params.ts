/** 查询参数解析与校验：参数错误一律 400，未知/停运公司一律 404 UNSUPPORTED */

import {
  BadRequestError,
  COMPANIES,
  getCompanyMeta,
  sortCompanies,
} from "@hsbus/core";
import type { CompanyId, CompanyMeta, Direction, LineSummary } from "@hsbus/core";
import { UnsupportedError } from "./errors.ts";

/** live 源按前端展示顺序（COMPANY_ORDER）排列：01 → 02 → 04 → 05 → 07 → 08 → 09 */
export const LIVE_COMPANIES: readonly CompanyMeta[] = sortCompanies(
  COMPANIES.filter((company) => company.status === "live"),
);

/** live 源（可按部署环境剔除被禁用的源，例如 Workers 上关掉 04/07/08） */
export function liveCompanies(disabled?: ReadonlySet<CompanyId>): CompanyMeta[] {
  if (!disabled || disabled.size === 0) return [...LIVE_COMPANIES];
  return LIVE_COMPANIES.filter((company) => !disabled.has(company.id));
}

/**
 * 解析单个公司参数：缺失 → 400；未知编号/停运公司 → 404 UNSUPPORTED。
 * 停运公司带上 core 里记录的 reason，前端可原样展示「为什么没有数据」。
 */
export function requireCompanyParam(raw: string | null): CompanyMeta {
  const value = raw?.trim() ?? "";
  if (value === "") {
    throw new BadRequestError("MISSING_COMPANY", "缺少参数 company（如 company=01，聚合请用 company=all）");
  }
  const meta = getCompanyMeta(value);
  if (!meta) {
    throw new UnsupportedError(404, `未知公司编号「${value}」，可用：01/02/04/05/08 或 all`);
  }
  if (meta.status !== "live") {
    throw new UnsupportedError(404, `「${meta.short}」数据源不可用：${meta.reason ?? "平台不可达"}`);
  }
  return meta;
}

export interface CompanyScope {
  /** 是否 company=all / 缺省（聚合 5 家） */
  all: boolean;
  companies: CompanyMeta[];
}

/**
 * 聚合类接口（lines/search）的范围解析：缺省或 all → 全部 live 源；
 * 其他值按单家校验（未知/停运 → 404）。
 */
export function resolveCompanyScope(
  raw: string | null,
  disabled?: ReadonlySet<CompanyId>,
): CompanyScope {
  const value = raw?.trim() ?? "";
  if (value === "" || value.toLowerCase() === "all") {
    return { all: true, companies: liveCompanies(disabled) };
  }
  const meta = requireCompanyParam(value);
  if (disabled?.has(meta.id)) {
    throw new UnsupportedError(
      404,
      `「${meta.short}」在当前部署中已禁用（该源使用非标准端口，Cloudflare Workers 不支持；改用 Node 服务器即可恢复）`,
    );
  }
  return { all: false, companies: [meta] };
}

export function requireNonEmptyParam(params: URLSearchParams, name: string): string {
  const value = params.get(name)?.trim() ?? "";
  if (value === "") throw new BadRequestError("MISSING_PARAM", `缺少参数 ${name}`);
  return value;
}

export function optionalParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name)?.trim() ?? "";
  return value === "" ? undefined : value;
}

/** direction：0=上行 / 1=下行；缺省按上行；其他值 400（不静默兜底，避免前端把方向搞反） */
export function parseDirection(raw: string | null, fallback: Direction = 0): Direction {
  if (raw === null || raw.trim() === "") return fallback;
  const value = raw.trim();
  if (value === "0") return 0;
  if (value === "1") return 1;
  throw new BadRequestError("BAD_DIRECTION", `direction 只能是 0（上行）或 1（下行），收到「${raw}」`);
}

/** ?refresh=1 跳过缓存；0/false/no 视为否（?refresh 空值按「是」处理） */
export function isRefresh(params: URLSearchParams): boolean {
  const value = params.get("refresh");
  if (value === null) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "0" && normalized !== "false" && normalized !== "no";
}

/**
 * 关键词归一化：NFKC（全角转半角）+ 小写 + 去空白。
 * 让「 游1 路 」「游１路」都能命中「游1路」。
 */
export function normalizeQuery(value: string | null | undefined): string {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

/**
 * 线路本地过滤：按名称/别名/业务编码做子串匹配。
 * 编码也参与匹配是为了「搜 6001 找到恒宇线路」这种用法，不影响名称匹配结果。
 */
export function matchLines(lines: readonly LineSummary[], normalizedQuery: string): LineSummary[] {
  if (normalizedQuery === "") return [...lines];
  return lines.filter((line) => {
    const haystack = normalizeQuery(`${line.name} ${line.alias ?? ""} ${line.code ?? ""}`);
    return haystack.includes(normalizedQuery);
  });
}

/** 前端搜索接口里每家最多返回多少条站点/线路 */
export const SEARCH_ITEM_LIMIT = 20;
