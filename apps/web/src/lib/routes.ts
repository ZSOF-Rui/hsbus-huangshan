/** 基于 location.hash 的极简路由（不引入 react-router；刷新后仍停留在当前视图） */
import type { CompanyId, Direction } from "@hsbus/core/types";
import { getCompanyMeta } from "./companies.ts";

export type AppRoute =
  | { name: "live" }
  | { name: "overview" }
  | { name: "line"; company: CompanyId; lineId: string; direction: Direction }
  | { name: "station"; keyword: string }
  | { name: "about" };

export type ViewName = AppRoute["name"];

const LIVE: AppRoute = { name: "live" };
const OVERVIEW: AppRoute = { name: "overview" };

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseHash(hash: string): AppRoute {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const clean = raw.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!clean) return OVERVIEW;
  const parts = clean.split("/");
  const [head, ...rest] = parts;
  switch (head) {
    case "live":
      return LIVE;
    case "line": {
      const company = rest[0];
      const lineId = rest[1];
      if (!company || !lineId) return OVERVIEW;
      const meta = getCompanyMeta(company);
      if (!meta) return OVERVIEW;
      const direction: Direction = rest[2] === "1" ? 1 : 0;
      return { name: "line", company: meta.id, lineId: safeDecode(lineId), direction };
    }
    case "station": {
      const keyword = rest.map(safeDecode).join("/").trim();
      return { name: "station", keyword };
    }
    case "about":
      return { name: "about" };
    default:
      return OVERVIEW;
  }
}

export function routeToHash(route: AppRoute): string {
  switch (route.name) {
    case "live":
      return "#/live";
    case "overview":
      return "#/";
    case "line":
      return `#/line/${route.company}/${encodeURIComponent(route.lineId)}/${route.direction}`;
    case "station":
      return route.keyword ? `#/station/${encodeURIComponent(route.keyword)}` : "#/station";
    case "about":
      return "#/about";
  }
}
