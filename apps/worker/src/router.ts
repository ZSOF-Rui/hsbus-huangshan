/**
 * 路由表。只有 7 个 GET 接口 + OPTIONS 预检；未知 /api/* → 404，非 GET → 405（由 app.ts 处理）。
 * 每个路由自带 Cache-Control，集中声明避免 handler 里各写各的。
 */

import { CACHE_CONTROL } from "./response.ts";
import { handleCompanies } from "./handlers/companies.ts";
import { handleHealth } from "./handlers/health.ts";
import { handleLine } from "./handlers/line.ts";
import { handleLines } from "./handlers/lines.ts";
import { handleLive } from "./handlers/live.ts";
import { handleRealtime } from "./handlers/realtime.ts";
import { handleSearch } from "./handlers/search.ts";
import { handleStation } from "./handlers/station.ts";
import type { RequestContext } from "./context.ts";
import type { RouteResult } from "./types.ts";

export type RouteHandler = (rc: RequestContext, params: URLSearchParams) => Promise<RouteResult>;

export interface RouteDef {
  path: string;
  cacheControl: string;
  handler: RouteHandler;
}

export const ROUTES: readonly RouteDef[] = [
  { path: "/api/health", cacheControl: CACHE_CONTROL.health, handler: handleHealth },
  { path: "/api/companies", cacheControl: CACHE_CONTROL.staticData, handler: handleCompanies },
  { path: "/api/lines", cacheControl: CACHE_CONTROL.staticData, handler: handleLines },
  { path: "/api/line", cacheControl: CACHE_CONTROL.staticData, handler: handleLine },
  { path: "/api/realtime", cacheControl: CACHE_CONTROL.realtime, handler: handleRealtime },
  { path: "/api/live", cacheControl: CACHE_CONTROL.realtime, handler: handleLive },
  { path: "/api/station", cacheControl: CACHE_CONTROL.station, handler: handleStation },
  { path: "/api/search", cacheControl: CACHE_CONTROL.search, handler: handleSearch },
];

/** 去掉末尾斜杠（/api/lines/ 与 /api/lines 等价），但保留根路径 */
export function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

export function matchRoute(pathname: string): RouteDef | undefined {
  const path = normalizePathname(pathname);
  return ROUTES.find((route) => route.path === path);
}

/** 是否属于 /api 命名空间（决定非 GET 方法回 405 还是 404） */
export function isApiPath(pathname: string): boolean {
  const path = normalizePathname(pathname);
  return path === "/api" || path.startsWith("/api/");
}
