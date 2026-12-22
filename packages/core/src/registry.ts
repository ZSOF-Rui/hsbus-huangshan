import type { AdapterFactory, BusAdapter } from "./adapter.ts";
import { COMPANIES } from "./companies.ts";
import type { FetchLike } from "./fetch-types.ts";
import {
  createDadao02Adapter,
  createDiiing09Adapter,
  createGuolang07Adapter,
  createHengyuAdapter,
  createUniApp01Adapter,
  createXiuning05Adapter,
} from "./providers/index.ts";
import type { CompanyId } from "./types.ts";

/**
 * 家族 → 适配器工厂。03/06 没有工厂（天迈平台把请求 302 到内网，公网不可用）。
 * 04 与 08 共用一个工厂，仅 baseUrl/company 不同（恒宇 LineServer 同构部署）。
 * 07 祁门 2026-10-21 域名复活，接国朗/畅行触摸屏适配器。
 */
const FACTORIES: Partial<Record<CompanyId, AdapterFactory>> = {
  "01": createUniApp01Adapter,
  "02": createDadao02Adapter,
  "04": createHengyuAdapter,
  "05": createXiuning05Adapter,
  "07": createGuolang07Adapter,
  "08": createHengyuAdapter,
  "09": createDiiing09Adapter,
};

export type AdapterRegistry = Map<CompanyId, BusAdapter>;

export interface RegistryOptions {
  /** 注入 fetch（单测用；线上走运行时全局 fetch） */
  fetchImpl?: FetchLike;
}

/** 为所有 live 源构造适配器实例（构造很轻，鉴权/数据都在 method 内按需懒加载） */
export function createRegistry(options: RegistryOptions = {}): AdapterRegistry {
  const registry: AdapterRegistry = new Map();
  for (const meta of COMPANIES) {
    if (meta.status !== "live" || !meta.baseUrl) continue;
    const factory = FACTORIES[meta.id];
    if (!factory) continue;
    registry.set(
      meta.id,
      factory({
        company: meta.id,
        baseUrl: meta.baseUrl,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      }),
    );
  }
  return registry;
}
