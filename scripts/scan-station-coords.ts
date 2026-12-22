/**
 * 站点坐标审计：用高德「Web服务」逐站复核离线坐标，找出严重偏移的站点。
 *
 * 判定不只看「高德说在哪」，还看该站在所属线路走廊里的位置是否合理 ——
 * 同名站（如两个「汽车站」）在高德 POI 里很容易命中错的那一个，单靠一方会误判。
 * 因此只有在「高德命中且比现值更贴近线路走廊」时才允许 --apply 覆盖。
 *
 * 用法：
 *   $env:AMAP_WEB_KEY="..."; node scripts\scan-station-coords.ts --company=04            # 只审计
 *   ... --company=all --apply                                                            # 审计并写回生成表
 *   ... --cache-only --apply                                                             # 只用缓存重算判定（不耗配额，改规则后复跑用这个）
 *   ... --threshold=1500 --limit=30                                                      # 小样本试跑
 *
 * 判定门槛：--corridor=2500 起疑、--drop-limit=8000 才允许置空、--out-region=15000 才判越界。
 * 产物：.tmp/coord-scan/<company>.json（逐站结论）、changed-<company>.json（需重绘的线路键）
 *       .tmp/coord-scan/amap-cache.json（高德响应缓存，重跑不再消耗配额）
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import { getCompanyMeta } from "../packages/core/src/companies.ts";
import { createXiuning05Adapter } from "../packages/core/src/providers/xiuning05.ts";
import { createDiiing09Adapter } from "../packages/core/src/providers/diiing09.ts";
import { stationCoords04, lineEnds04 } from "../packages/core/src/providers/data/dump-04.ts";
import { stationCoords07, lineEnds07 } from "../packages/core/src/providers/data/dump-07.ts";
import { stationCoords08, lineEnds08 } from "../packages/core/src/providers/data/dump-08.ts";
import { xiuningStationCoords } from "../packages/core/src/providers/data/xiuning-station-coords.ts";

const KEY = process.env.AMAP_WEB_KEY?.trim() ?? "";
const args = process.argv.slice(2);
const arg = (name: string, dflt = "") => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
const flag = (name: string) => args.includes(`--${name}`);

const COMPANY = arg("company", "all");
const THRESHOLD = Number(arg("threshold", "1200")); // 米：与高德分歧超过此值视为偏移
const CORRIDOR_LIMIT = Number(arg("corridor", "2500")); // 米：离走廊超过此值视为可疑点（只标记）
const DROP_LIMIT = Number(arg("drop-limit", "8000")); // 米：偏离超过此值才允许直接置空（严重偏移）
const OUT_REGION_LIMIT = Number(arg("out-region", "15000")); // 米：超出本地区这么远才算越界
const LIMIT = Number(arg("limit", "0"));
/** --cache-only：只用已有高德缓存重算结论，一条都不新查（改判定规则后免费复跑，不耗配额） */
const CACHE_ONLY = flag("cache-only");
/** --severe-only：只把本地几何判为可疑的站送高德复核。个人 key 搜索类日配额约 1000 次，全量扫不动 */
const SEVERE_ONLY = flag("severe-only");
/** --missing-only：只把「现在没有坐标」的站送高德补点，已有坐标的站不消耗配额（补漏专用） */
const MISSING_ONLY = flag("missing-only");
const companies = COMPANY === "all" ? ["04", "05", "07", "08", "09"] : [COMPANY];

const OUT_DIR = resolve(process.cwd(), ".tmp/coord-scan");
const CACHE_FILE = resolve(OUT_DIR, "amap-cache.json");
const NAMES05_FILE = resolve(OUT_DIR, "names-05.json");
const LIVE09_FILE = resolve(OUT_DIR, "live-09.json");

/* ---------------- 公司配置 ---------------- */

interface CompanyCfg {
  city: string;
  /** lngMin, latMin, lngMax, latMax —— 略宽于行政区，越界即为硬错误 */
  bbox: [number, number, number, number];
  /** 全部站名（含完全没有坐标的） */
  names: string[];
  coords: Record<string, { lng: number; lat: number }>;
  /** 线路键 → 站名序列（按站序），用于走廊判定 */
  routes: Record<string, string[]>;
  dataFile: string;
  /** 坐标由源站实时下发（09），没有离线表可写回，只能出报告 */
  reportOnly?: boolean;
}

type DumpLine = { nativeId: string; name: string; directions: number[]; stations: Array<{ name: string; seq: number; direction: number }> };

function readDump(company: string): DumpLine[] {
  const file = resolve(process.cwd(), `stations-dump-${company}.json`);
  if (!existsSync(file)) return [];
  return (JSON.parse(readFileSync(file, "utf8")) as { lines: DumpLine[] }).lines;
}

function routesOf(lines: DumpLine[], companyId: string): Record<string, string[]> {
  const routes: Record<string, string[]> = {};
  for (const line of lines) {
    for (const direction of line.directions) {
      const seqs = line.stations
        .filter((s) => s.direction === direction)
        .sort((a, b) => a.seq - b.seq)
        .map((s) => s.name);
      if (seqs.length >= 2) routes[`${companyId}:${line.nativeId}:${direction}`] = seqs;
    }
  }
  return routes;
}

/** dump-XX.ts 里已有的起终点表要随生成表一起写回，不能丢 */
const LINE_ENDS: Record<string, Record<string, { start: string; end: string }>> = {
  "04": lineEnds04,
  "07": lineEnds07,
  "08": lineEnds08,
};

/** 源站根地址：一律从 companies.ts 取，避免手抄 IP/端口（历史事故见 AGENTS 规则 1） */
function companyBaseUrl(id: string): string {
  const url = getCompanyMeta(id)?.baseUrl;
  if (!url) throw new Error(`companies.ts 里没有 ${id} 的 baseUrl`);
  return url;
}

/** 05 的站名/线路顺序只能从源站实时抓取（结果缓存到 .tmp，重跑不再打源站） */
async function stationNames05(): Promise<{ names: string[]; routes: Record<string, string[]> }> {
  if (existsSync(NAMES05_FILE)) {
    return JSON.parse(readFileSync(NAMES05_FILE, "utf8")) as { names: string[]; routes: Record<string, string[]> };
  }
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
  // 源站地址只认 companies.ts（AGENTS 规则 1），不在脚本里手抄
  const adapter = createXiuning05Adapter({ company: "05", baseUrl: companyBaseUrl("05") });
  const lines = await adapter.listLines(ctx);
  const names: string[] = [];
  const routes: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (const line of lines) {
    const id = `${line.nativeId}:${line.direction}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const detail = await adapter.getLine(line.nativeId, line.direction, ctx).catch(() => null);
    if (!detail) continue;
    const seq: string[] = [];
    for (const s of detail.stations.sort((a, b) => a.seq - b.seq)) {
      seq.push(s.name);
      if (!names.includes(s.name)) names.push(s.name);
    }
    if (seq.length >= 2) routes[`05:${line.nativeId}:${line.direction}`] = seq;
    await new Promise((r) => setTimeout(r, 400)); // 源站是整页渲染，额外限速
  }
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(NAMES05_FILE, JSON.stringify({ names, routes }, null, 2), "utf8");
  return { names, routes };
}

/**
 * 09 黄山区：坐标由源站实时下发（GCJ-02），没有离线表，所以这里抓一次全量线路顺序 + 现值坐标，
 * 落盘缓存（重跑不打源站），只做体检报告，不写回。
 */
async function liveStations09(): Promise<{ names: string[]; coords: Record<string, { lng: number; lat: number }>; routes: Record<string, string[]> }> {
  if (existsSync(LIVE09_FILE)) {
    return JSON.parse(readFileSync(LIVE09_FILE, "utf8")) as {
      names: string[];
      coords: Record<string, { lng: number; lat: number }>;
      routes: Record<string, string[]>;
    };
  }
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
  const adapter = createDiiing09Adapter({ company: "09", baseUrl: companyBaseUrl("09") });
  const lines = await adapter.listLines(ctx);
  const names: string[] = [];
  const coords: Record<string, { lng: number; lat: number }> = {};
  const routes: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (const line of lines) {
    const id = `${line.nativeId}:${line.direction}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const detail = await adapter.getLine(line.nativeId, line.direction, ctx).catch(() => null);
    if (!detail) continue;
    const seq = detail.stations
      .slice()
      .sort((a, b) => a.seq - b.seq)
      .map((s) => {
        names.push(s.name);
        if (s.point.lng !== 0 && s.point.lat !== 0) coords[s.name] = { lng: s.point.lng, lat: s.point.lat };
        return s.name;
      });
    if (seq.length >= 2) routes[`09:${line.nativeId}:${line.direction}`] = seq;
    await new Promise((r) => setTimeout(r, 300));
  }
  const result = { names: [...new Set(names)], coords, routes };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(LIVE09_FILE, JSON.stringify(result, null, 2), "utf8");
  return result;
}

async function buildCfg(company: string): Promise<CompanyCfg | null> {
  const preset: Record<string, { city: string; bbox: [number, number, number, number]; coords: Record<string, { lng: number; lat: number }>; dataFile: string; reportOnly?: boolean }> = {
    "04": { city: "歙县", bbox: [118.0, 29.4, 118.95, 30.25], coords: stationCoords04.stations ?? {}, dataFile: "packages/core/src/providers/data/dump-04.ts" },
    "07": { city: "祁门", bbox: [117.1, 29.35, 118.1, 30.3], coords: stationCoords07.stations ?? {}, dataFile: "packages/core/src/providers/data/dump-07.ts" },
    "08": { city: "黄山", bbox: [117.1, 29.3, 119.0, 30.5], coords: stationCoords08.stations ?? {}, dataFile: "packages/core/src/providers/data/dump-08.ts" },
    "05": { city: "休宁", bbox: [117.6, 29.3, 118.6, 30.1], coords: xiuningStationCoords.stations ?? {}, dataFile: "packages/core/src/providers/data/xiuning-station-coords.ts" },
    "09": { city: "黄山区", bbox: [117.7, 29.9, 118.75, 30.75], coords: {}, dataFile: "", reportOnly: true },
  };
  const p = preset[company];
  if (!p) return null;

  if (company === "09") {
    if (!existsSync(LIVE09_FILE)) console.log("  [09] 从源站抓取站点坐标与线路顺序（首次较慢，结果缓存）…");
    const live = await liveStations09();
    return { ...p, names: live.names, coords: live.coords, routes: live.routes };
  }

  if (company === "05") {
    if (!existsSync(NAMES05_FILE)) console.log("  [05] 从源站抓取站名与线路顺序（首次较慢，结果缓存）…");
    const { names, routes } = await stationNames05();
    return { ...p, names: [...new Set([...names, ...Object.keys(p.coords)])], coords: p.coords, routes };
  }
  const lines = readDump(company);
  const dumpNames = lines.flatMap((l) => l.stations.map((s) => s.name));
  return { ...p, names: [...new Set([...dumpNames, ...Object.keys(p.coords)])], coords: p.coords, routes: routesOf(lines, company) };
}

/* ---------------- 几何 ---------------- */

function haversine(a: { lng: number; lat: number }, b: { lng: number; lat: number }): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

function inBox(bbox: [number, number, number, number], p: { lng: number; lat: number }): boolean {
  return p.lng >= bbox[0] && p.lng <= bbox[2] && p.lat >= bbox[1] && p.lat <= bbox[3];
}

/** 点到本地区矩形边界的距离（米）：框是手工划的，只差几十公里以内不判越界 */
function outsideBoxMeters(bbox: [number, number, number, number], p: { lng: number; lat: number }): number {
  return haversine({ lng: Math.min(Math.max(p.lng, bbox[0]), bbox[2]), lat: Math.min(Math.max(p.lat, bbox[1]), bbox[3]) }, p);
}

/**
 * 走廊期望点：取该站在其线路上、左右最近两个「有坐标且不越界」邻居的中点。
 * 一条线不合理就用最近的那条（跨度过大的段本身不可信）。
 */
function corridorExpectation(cfg: CompanyCfg, name: string): { point: { lng: number; lat: number }; hops: number } | null {
  const candidates: Array<{ lng: number; lat: number; hops: number }> = [];
  for (const seq of Object.values(cfg.routes)) {
    const idx = seq.indexOf(name);
    if (idx < 0) continue;
    let prev: { lng: number; lat: number } | null = null;
    let next: { lng: number; lat: number } | null = null;
    for (let i = idx - 1; i >= 0 && prev === null; i--) {
      const c = cfg.coords[seq[i]!];
      if (c && c.lng !== 0 && inBox(cfg.bbox, c)) prev = c;
    }
    for (let i = idx + 1; i < seq.length && next === null; i++) {
      const c = cfg.coords[seq[i]!];
      if (c && c.lng !== 0 && inBox(cfg.bbox, c)) next = c;
    }
    if (prev && next) {
      const hops = haversine(prev, next);
      if (hops > 8000) continue;
      candidates.push({ lng: (prev.lng + next.lng) / 2, lat: (prev.lat + next.lat) / 2, hops });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.hops - b.hops);
  const best = candidates[0]!;
  return { point: { lng: best.lng, lat: best.lat }, hops: best.hops };
}

/* ---------------- 高德请求（全局 1QPS 节流 + 失败不缓存） ---------------- */

/** 个人 key 的搜索类接口约 1QPS，超限返回 10021 CUQPS_HAS_EXCEEDED_THE_LIMIT */
const MIN_INTERVAL_MS = Number(arg("interval", "1100"));
let lastRequestAt = 0;

async function throttle(): Promise<void> {
  const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
  lastRequestAt = Math.max(Date.now(), lastRequestAt + MIN_INTERVAL_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

interface AmapHit {
  lng: number;
  lat: number;
  name: string;
  district: string;
  kind: "bus" | "poi" | "geocode";
}

/** 缓存的是「全部候选」而非单个结论：换判定规则重跑不必再消耗配额 */
type Cache = Record<string, AmapHit[]>;
const cache: Cache = (() => {
  if (!existsSync(CACHE_FILE)) return {};
  const raw = JSON.parse(readFileSync(CACHE_FILE, "utf8")) as Record<string, unknown>;
  // 旧格式（单值/null）一律丢弃，重新查询
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => Array.isArray(v))) as Cache;
})();
let cacheDirty = false;
let apiCalls = 0;
/** 配额是按接口分别算的（搜索 place/text 已耗尽，地理编码 direction/geocode 还有），所以逐路径冷却 */
const quotaDeadAt = new Map<string, number>();
/** 10044 有分钟级窗口（缓存命中后同一 key 很快又通），所以只冷却，不再永久判定 */
const QUOTA_COOLDOWN_MS = Number(arg("quota-cooldown", "180000"));

function quotaPath(url: string): string {
  return url.split("?")[0]!.replace("https://restapi.amap.com", "");
}

function isQuotaDead(url: string): boolean {
  const path = quotaPath(url);
  const at = quotaDeadAt.get(path);
  if (at === undefined) return false;
  if (Date.now() - at >= QUOTA_COOLDOWN_MS) {
    quotaDeadAt.delete(path);
    return false;
  }
  return true;
}

/** 供日志/结论用：本次运行是否有任一接口配额耗尽 */
function anyQuotaDead(): boolean {
  return quotaDeadAt.size > 0;
}

/** @returns 解析成功的高德响应；配额耗尽/持续失败返回 null（调用方不得缓存 null） */
async function amapGet(url: string): Promise<Record<string, unknown> | null> {
  if (isQuotaDead(url)) return null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    await throttle();
    let json: Record<string, unknown>;
    try {
      apiCalls++;
      const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      if (attempt === 4) return null;
      await new Promise((r) => setTimeout(r, attempt * 1500));
      continue;
    }
    if (String(json.status) === "1") return json;
    const info = String(json.info ?? "");
    const code = String(json.infocode ?? "");
    if (/DAILY|USER_DAILY|QUOTA/i.test(info) || code === "10003") {
      console.warn(`  !! ${quotaPath(url)} 日配额耗尽（${code} ${info}），冷却 ${QUOTA_COOLDOWN_MS / 1000}s；期间改用其他接口或本地审计`);
      quotaDeadAt.set(quotaPath(url), Date.now());
      return null;
    }
    if (attempt === 4) return null; // 10021 CUQPS 等瞬时错误：退避重试；其它错误也不缓存
    await new Promise((r) => setTimeout(r, 2500));
  }
  return null;
}

function toHit(poi: Record<string, unknown>, kind: AmapHit["kind"], bbox: [number, number, number, number]): AmapHit | null {
  const [lng, lat] = String(poi.location ?? "").split(",").map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !inBox(bbox, { lng: lng!, lat: lat! })) return null;
  return {
    lng: lng!,
    lat: lat!,
    name: String(poi.name ?? ""),
    district: `${String(poi.pname ?? "")}${String(poi.cityname ?? "")}${String(poi.adname ?? "")}`,
    kind,
  };
}

/** 站名同音/近形字很多（佳苑↔家园、公交站后缀），归一化后再比较 */
function norm(s: string): string {
  return s
    .replace(/[(（].*?[)）]/g, "")
    .replace(/\s+/g, "")
    .replace(/[苑园院]/g, "园")
    .replace(/[路道]/g, "路")
    .replace(/[镇乡镇村]/g, (m) => (m === "村" || m === "镇" ? "" : m))
    .replace(/站$/, "");
}

/** 3=完全一致 2=互相包含 1=仅一字之差（等长或差 1 字） */
function nameScore(name: string, poiName: string): number {
  const a = norm(name);
  const b = norm(poiName);
  if (a === "" || b === "") return 0;
  if (a === b) return 3;
  if (a.includes(b) || b.includes(a)) return 2;
  if (Math.abs(a.length - b.length) > 1) return 0;
  let diff = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) diff++;
  return diff <= 1 ? 1 : 0;
}

/** 拉取该站名在高德里的全部候选（公交站类型优先，其次任意 POI，最后地理编码兜底） */
async function amapCandidates(company: string, cfg: CompanyCfg, name: string): Promise<AmapHit[] | null> {
  const cacheKey = `${company}|${name}`;
  const cached = cache[cacheKey];
  if (cached) return cached;
  // 没 key / 只重放缓存时不查询，但缓存命中照样可用（配额是按天算的，结论不该重跑）
  if (CACHE_ONLY || KEY === "") return null;
  const base = "https://restapi.amap.com/v3/";
  const city = encodeURIComponent(cfg.city);
  const kw = encodeURIComponent(name);
  const collect: AmapHit[] = [];
  const seen = new Set<string>();
  const push = (hit: AmapHit | null, score: number) => {
    if (!hit || score === 0) return;
    const k = `${hit.lng.toFixed(5)},${hit.lat.toFixed(5)}`;
    if (seen.has(k)) return;
    seen.add(k);
    collect.push(hit);
  };

  // 搜索接口和地理编码接口是两条独立配额：搜索今天耗尽了，仍可只用地理编码继续审计
  let anyOk = false;
  let searchOk = false;
  const busUrl = `${base}place/text?key=${KEY}&keywords=${kw}&city=${city}&citylimit=true&types=%E4%BA%A4%E9%80%9A%E8%AE%BE%E6%96%BD%E6%9C%8D%E5%8A%A1%3B%E5%85%AC%E4%BA%A4%E8%BD%A6%E7%AB%99&offset=12&page=1&extensions=base`;
  const anyUrl = `${base}place/text?key=${KEY}&keywords=${kw}&city=${city}&citylimit=true&offset=12&page=1&extensions=base`;
  const geoUrl = `${base}geocode/geo?key=${KEY}&address=${kw}&city=${city}`;

  if (!isQuotaDead(busUrl)) {
    const busJson = await amapGet(busUrl);
    if (busJson) {
      anyOk = true;
      searchOk = true;
      for (const poi of (busJson.pois as Array<Record<string, unknown>> | undefined) ?? []) {
        push(toHit(poi, "bus", cfg.bbox), nameScore(name, String(poi.name ?? "")));
      }
    }
  }
  if (collect.length === 0 && !isQuotaDead(anyUrl)) {
    const anyJson = await amapGet(anyUrl);
    if (anyJson) {
      anyOk = true;
      searchOk = true;
      for (const poi of (anyJson.pois as Array<Record<string, unknown>> | undefined) ?? []) {
        push(toHit(poi, "poi", cfg.bbox), nameScore(name, String(poi.name ?? "")));
      }
    }
  }
  if (collect.length === 0 && !isQuotaDead(geoUrl)) {
    const geo = await amapGet(geoUrl);
    if (geo) {
      anyOk = true;
      const g = (geo.geocodes as Array<Record<string, unknown>> | undefined)?.[0];
      // 地理编码对纯站名不可靠，只接受明确命中兴趣点/住宅区/道路门牌的
      if (g && String(g.level ?? "").match(/门牌号|道路|兴趣点|住宅区|商圈/)) {
        push(toHit({ location: g.location, name, pname: "", cityname: g.city, adname: g.district }, "geocode", cfg.bbox), 2);
      }
    }
  }
  if (!anyOk) return null; // 一个接口都没成功：不写缓存，下次还会重试
  // 只有地理编码答过、搜索没答过的「空结果」不算结论：本次按没命中处理，但不固化进缓存
  if (collect.length === 0 && !searchOk) return [];
  cache[cacheKey] = collect;
  cacheDirty = true;
  return collect;
}

/**
 * 同线路「最近的一个有坐标同伴」有多远。
 * 走廊中点会误杀端点站和「邻居才是错点」的情况：现值离全线同伴都不足 8km 就不算孤岛，不动它。
 */
function nearestMateMeters(cfg: CompanyCfg, name: string, point: { lng: number; lat: number }): number | null {
  let best: number | null = null;
  for (const seq of Object.values(cfg.routes)) {
    if (!seq.includes(name)) continue;
    for (const mate of seq) {
      if (mate === name) continue;
      const c = cfg.coords[mate];
      if (!c || c.lng === 0) continue;
      const d = haversine(point, c);
      if (best === null || d < best) best = d;
    }
  }
  return best;
}

/** 没有走廊参照时，只接受「唯一候选 + 站名完全一致」的高德命中，其余一律不自动写 */
function soleExactMatch(cands: AmapHit[] | null, amap: AmapHit | null, name: string): boolean {
  // geocode 命中的 name 就是查询词本身，不能当「同名证据」
  return cands !== null && cands.length === 1 && amap !== null && amap.kind !== "geocode" && nameScore(name, amap.name) >= 3;
}

function pickCandidate(
  cands: AmapHit[],
  name: string,
  expectation: { lng: number; lat: number } | null,
  fallback: { lng: number; lat: number } | null,
): AmapHit | null {
  if (cands.length === 0) return null;
  const anchor = expectation ?? fallback;
  return cands
    .slice()
    .sort((a, b) => {
      const s = nameScore(name, b.name) - nameScore(name, a.name);
      if (s !== 0) return s;
      const kindRank = (h: AmapHit) => (h.kind === "bus" ? 0 : h.kind === "poi" ? 1 : 2);
      const k = kindRank(a) - kindRank(b);
      if (k !== 0) return k;
      if (!anchor) return 0;
      return haversine(a, anchor) - haversine(b, anchor);
    })[0]!;
}

/* ---------------- 逐站判定 ---------------- */

interface StationAudit {
  name: string;
  stored: { lng: number; lat: number } | null;
  amap: AmapHit | null;
  amapCands: number;
  amapDistM: number | null;
  corridorDistM: number | null;
  nearestMateM: number | null;
  amapCorridorDistM: number | null;
  flags: string[];
  verdict: "ok" | "offset" | "out-of-region" | "fill" | "drop" | "no-amap-hit" | "needs-review" | "query-failed";
  suggested: { lng: number; lat: number } | null;
}

async function scanCompany(cfg: CompanyCfg, company: string): Promise<StationAudit[]> {
  const dupCoord = new Map<string, string[]>();
  for (const [n, p] of Object.entries(cfg.coords)) {
    if (p.lng === 0) continue;
    const k = `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`;
    dupCoord.set(k, [...(dupCoord.get(k) ?? []), n]);
  }

  const results: StationAudit[] = [];
  const names = LIMIT > 0 ? cfg.names.slice(0, LIMIT) : cfg.names;
  let done = 0;
  for (const name of names) {
    const stored = cfg.coords[name];
    const hasCoord = stored !== undefined && stored.lng !== 0;
    const corridor = corridorExpectation(cfg, name);
    const expectation = corridor ? corridor.point : null;
    const flags: string[] = [];

    /* 本地几何先算完：这些判定不需要配额，用它来决定值不值得打高德 */
    const storedCorridorDist = corridor && hasCoord ? haversine(stored!, corridor.point) : null;
    const storedOutsideM = hasCoord ? outsideBoxMeters(cfg.bbox, stored!) : 0;
    const nearestMate = hasCoord ? nearestMateMeters(cfg, name, stored!) : null;
    /** 本地区框是手划的：只差在框外 15km 以内不判越界，避免把框划小了误杀正确站点 */
    const outOfRegion = hasCoord && storedOutsideM > OUT_REGION_LIMIT;
    const corridorBad = storedCorridorDist !== null && storedCorridorDist > CORRIDOR_LIMIT;
    if (outOfRegion) flags.push(`out-of-region:${storedOutsideM}m`);
    if (corridorBad) flags.push(`corridor-deviation:${storedCorridorDist}m`);
    const suspect =
      outOfRegion ||
      corridorBad ||
      (nearestMate !== null && nearestMate > DROP_LIMIT) ||
      (!hasCoord && corridor !== null);

    const skippedByPrefilter = (SEVERE_ONLY && !suspect) || (MISSING_ONLY && hasCoord);
    const cands = skippedByPrefilter ? null : await amapCandidates(company, cfg, name);
    const amap = cands ? pickCandidate(cands, name, expectation, hasCoord ? stored! : null) : null;
    const amapCorridorDist = corridor && amap ? haversine(amap, corridor.point) : null;
    const amapDistM = amap && hasCoord ? haversine(stored!, amap) : null;
    const amapDisagree = amapDistM !== null && amapDistM > THRESHOLD;
    if (amapDisagree) flags.push(`amap-disagree:${amapDistM}m`);
    if (cands && cands.length > 1) flags.push(`ambiguous-name:${cands.length}候选`);
    const dup = dupCoord.get(`${stored?.lng.toFixed(5)},${stored?.lat.toFixed(5)}`);
    if (hasCoord && dup && dup.length > 1) flags.push(`shared-coord:${dup.join("/")}`);

    /** 高德点能否覆盖现值：有走廊参照时按「更贴走廊且不超上限」，无参照时只接受唯一且同名命中 */
    const amapIsBetter =
      amap !== null &&
      inBox(cfg.bbox, amap) &&
      (corridor
        ? amapCorridorDist !== null && amapCorridorDist <= CORRIDOR_LIMIT && (storedCorridorDist === null || amapCorridorDist < storedCorridorDist)
        : soleExactMatch(cands, amap, name));

    let verdict: StationAudit["verdict"];
    let suggested: { lng: number; lat: number } | null = null;

    if (cands === null) {
      if (skippedByPrefilter) {
        // 本地几何挑不出毛病，配额就不花在这儿；无坐标又没走廊参照的站留给人工/第二天
        verdict = hasCoord ? "ok" : "needs-review";
        flags.push("local-only");
      } else {
        verdict = KEY === "" ? "query-failed" : hasCoord ? "needs-review" : "query-failed";
        flags.push(KEY === "" ? "no-amap-key" : CACHE_ONLY ? "not-cached" : anyQuotaDead() ? "quota-exhausted" : "query-failed");
      }
    } else if (!hasCoord) {
      /**
       * 补坐标没有现值可对照，只能靠「在本地区 + 贴线路走廊」把同名异地站筛掉：
       * 歙县/休宁一带 加油站、派出所、中心小学 每个乡镇都有一个，取错等于凭空造点。
       * 拿不准就留空（{0,0}+noCoord 是诚实的），交给人再看。
       */
      if (amap === null) {
        verdict = "no-amap-hit";
      } else if (amapIsBetter) {
        verdict = "fill";
        suggested = { lng: amap.lng, lat: amap.lat };
      } else {
        verdict = "needs-review";
        flags.push(amapCorridorDist !== null ? `untrusted-candidate:${amapCorridorDist}m` : "untrusted-candidate:多候选且无走廊参照");
      }
    } else if (outOfRegion || corridorBad || amapDisagree) {
      /**
       * 现值可疑（越界 / 不在线路走廊上 / 与高德分歧大），按证据强弱分四档：
       * ① 高德有个更贴走廊的点 → 修正；
       * ② 只有走廊反对、高德却支持现值（或现值离本线同伴并不远）→ 保留，标记待查 ——
       *    很可能是相邻两站的坐标错了，动这个只会更糟；
       * ③ 两边都反对、且是「严重」级（离全线同伴 >8km 的孤岛，或真出本地区 >15km）→ 置空，
       *    留一个 30km 外的点会把整条线路的走向拖歪；
       * ④ 其余几公里的边缘偏差 → 保留现值，标 needs-review，等更高置信的证据再动。
       */
      const island = nearestMate === null || nearestMate > DROP_LIMIT;
      const severe = (storedCorridorDist !== null && storedCorridorDist > DROP_LIMIT && island) || storedOutsideM > OUT_REGION_LIMIT;
      const amapSupportsStored = amapDistM !== null && amapDistM <= THRESHOLD;
      if (amap && amapIsBetter) {
        verdict = "offset";
        suggested = { lng: amap.lng, lat: amap.lat };
      } else if (amapSupportsStored || (!outOfRegion && !corridorBad)) {
        verdict = "needs-review";
        flags.push(amapSupportsStored ? "amap-supports-stored" : "minor-deviation-kept");
      } else if (severe) {
        verdict = "drop";
        flags.push("no-reliable-replacement");
      } else {
        verdict = "needs-review";
        flags.push("minor-deviation-kept");
      }
    } else {
      verdict = "ok";
    }

    results.push({
      name,
      stored: hasCoord ? stored! : null,
      amap,
      amapCands: cands?.length ?? -1,
      amapDistM,
      corridorDistM: storedCorridorDist,
      nearestMateM: nearestMate,
      amapCorridorDistM: amapCorridorDist,
      flags,
      verdict,
      suggested,
    });

    done++;
    if (done % 50 === 0) console.log(`  [${company}] ${done}/${names.length}（高德调用 ${apiCalls}，缓存 ${Object.keys(cache).length}${anyQuotaDead() ? " 配额耗尽" : ""}）`);
    if (done % 100 === 0) writeFileSync(resolve(OUT_DIR, `${company}.json`), JSON.stringify({ company, stations: results }, null, 2), "utf8");
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    resolve(OUT_DIR, `${company}.json`),
    JSON.stringify({ company, threshold: THRESHOLD, corridorLimit: CORRIDOR_LIMIT, generatedAt: new Date().toISOString(), stations: results }, null, 2),
    "utf8",
  );
  return results;
}

function writeBack(company: string, cfg: CompanyCfg, fixes: Map<string, { lng: number; lat: number }>, drops: string[]): void {
  const merged = { ...cfg.coords };
  for (const [n, p] of fixes) merged[n] = p;
  for (const n of drops) if (merged[n]) merged[n] = { lng: 0, lat: 0 };
  const varName = company === "05" ? "xiuningStationCoords" : `stationCoords${company}`;
  const lineEnds = LINE_ENDS[company];
  const body = `/**
 * ${company} 站点坐标${lineEnds ? " + 线路起终点" : ""}（scripts/build-data-from-dump.ts 生成，scripts/scan-station-coords.ts 按线路走廊+高德复核修正，勿手改）。
 * 坐标：高德 Web服务 POI/地理编码（GCJ-02）；{0,0} 表示未能可靠定位，前端跳过打点。
 */
import type { StationCoordFile } from "../station-coords.ts";

export const ${varName}: StationCoordFile = {
  generatedAt: ${JSON.stringify(new Date().toISOString())},
  source: "amap-web-service-geocode",
${company === "05" ? '  city: "休宁县",\n' : ""}  stations: {
${Object.entries(merged)
  .map(([n, p]) => `    ${JSON.stringify(n)}: { lng: ${p.lng}, lat: ${p.lat} },`)
  .join("\n")}
  },
};
${
  lineEnds
    ? `
export const lineEnds${company}: Record<string, { start: string; end: string }> = {
${Object.entries(lineEnds)
  .map(([k, v]) => `  ${JSON.stringify(k)}: { start: ${JSON.stringify(v.start)}, end: ${JSON.stringify(v.end)} },`)
  .join("\n")}
};
`
    : ""
}`;
  writeFileSync(resolve(process.cwd(), cfg.dataFile), body, "utf8");
  console.log(`  [${company}] 写回 ${cfg.dataFile}（修正/新增 ${fixes.size} 站，置空 ${drops.length} 站）`);
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  if (KEY === "") console.warn("!! 未设置 AMAP_WEB_KEY —— 仅做本地走廊/越界审计，不调用高德");
  const summary: Array<{ company: string; total: number; byVerdict: Record<string, number>; changed: number; redraw: number }> = [];

  for (const company of companies) {
    console.log(`\n=== ${company} 站点坐标审计 ===`);
    const cfg = await buildCfg(company);
    if (!cfg) {
      console.warn(`  跳过未知公司 ${company}`);
      continue;
    }
    console.log(`  站名 ${cfg.names.length}（已有坐标 ${Object.values(cfg.coords).filter((p) => p.lng !== 0).length}），线路方向 ${Object.keys(cfg.routes).length} 条`);
    const results = await scanCompany(cfg, company);
    const byVerdict: Record<string, number> = {};
    for (const r of results) byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + 1;

    const fixes = new Map<string, { lng: number; lat: number }>();
    for (const r of results) {
      // 只有明确判「修正/补全」的才写回；needs-review 的 suggested 只作参考，不落到生成表
      if (r.verdict !== "offset" && r.verdict !== "fill") continue;
      if (r.suggested && (r.stored === null || r.suggested.lng !== r.stored.lng || r.suggested.lat !== r.stored.lat)) {
        fixes.set(r.name, r.suggested);
      }
    }
    const drops = results.filter((r) => r.verdict === "drop").map((r) => r.name);

    if (cfg.reportOnly) {
      if (fixes.size + drops.length > 0) console.log(`  [${company}] 坐标由源站实时下发，只报告不写回（可疑 ${fixes.size + drops.length} 站）`);
    } else if (flag("apply") && (fixes.size > 0 || drops.length > 0)) writeBack(company, cfg, fixes, drops);

    const changedKeys = [...fixes.keys(), ...drops];
    const redraw = Object.entries(cfg.routes)
      .filter(([, seq]) => seq.some((n) => changedKeys.includes(n)))
      .map(([k]) => k);
    writeFileSync(resolve(OUT_DIR, `changed-${company}.json`), JSON.stringify({ fixed: Object.fromEntries(fixes), dropped: drops, redrawLines: redraw }, null, 2), "utf8");
    console.log(`  [${company}] 变动 ${fixes.size + drops.length} 站 → 需重绘线路 ${redraw.length} 条`);
    summary.push({ company, total: results.length, byVerdict, changed: fixes.size + drops.length, redraw: redraw.length });
  }

  if (cacheDirty) writeFileSync(CACHE_FILE, JSON.stringify(cache), "utf8");
  console.log(`\n高德调用 ${apiCalls} 次，缓存命中后共 ${Object.keys(cache).length} 站${anyQuotaDead() ? "（部分接口日配额耗尽，结果不完整）" : ""}`);
  console.log("\n===== 汇总 =====");
  for (const s of summary) console.log(`${s.company}: 共 ${s.total} 站`, JSON.stringify(s.byVerdict));

  const bad = summary
    .flatMap((s) => {
      const file = resolve(OUT_DIR, `${s.company}.json`);
      if (!existsSync(file)) return [];
      return (JSON.parse(readFileSync(file, "utf8")) as { stations: StationAudit[] }).stations;
    })
    .filter((r) => ["offset", "out-of-region", "drop", "needs-review"].includes(r.verdict))
    .sort((a, b) => (b.corridorDistM ?? 0) - (a.corridorDistM ?? 0))
    .slice(0, 30);
  console.log(`\n===== 问题站点（共 ${bad.length} 例展示，全部见 .tmp/coord-scan/*.json）=====`);
  for (const r of bad) {
    console.log(
      `${r.name}  ${r.verdict}  走廊偏离=${r.corridorDistM ?? "-"}m  最近同伴=${r.nearestMateM ?? "-"}m  高德分歧=${r.amapDistM ?? "-"}m  候选=${r.amapCands}  ${r.flags.filter((f) => !f.startsWith("corridor-deviation") && !f.startsWith("amap-disagree")).join(",")}`,
    );
  }
}

await main();
