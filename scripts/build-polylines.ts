/**
 * 用高德「Web服务」驾车路径规划，为「只有站点、没有线路轨迹」的公司生成线路走向折线。
 *
 * - 输入：04/07/08 用仓库根的 stations-dump-<id>.json（站点顺序）+ 生成的坐标表；05 用适配器实时详情
 * - 对每条线路/方向：按站序取有坐标的站，作为 origin/waypoints/destination，调
 *   /v3/direction/driving（最多 16 个途经点，分段拼接），收集 steps[].polyline → [[lng,lat],...]
 * - 输出：packages/core/src/providers/data/polyline-<company>.ts（运行时零地图调用）
 *
 * 用法：$env:AMAP_WEB_KEY="..."; node scripts/build-polylines.ts --company=04|07|08|05|all
 * 增量：`--only-changed` 只重绘 `.tmp/coord-scan/changed-<company>.json` 里 `redrawLines` 列出的方向，
 * 其余条目从现有 `polyline-<company>.ts` 原样保留（改完站点坐标后用它省钱省时间）。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import { getCompanyMeta } from "../packages/core/src/companies.ts";
import { createXiuning05Adapter } from "../packages/core/src/providers/xiuning05.ts";
import { stationCoords04 } from "../packages/core/src/providers/data/dump-04.ts";
import { stationCoords07 } from "../packages/core/src/providers/data/dump-07.ts";
import { stationCoords08 } from "../packages/core/src/providers/data/dump-08.ts";
import { xiuningStationCoords } from "../packages/core/src/providers/data/xiuning-station-coords.ts";
import { polyline04 } from "../packages/core/src/providers/data/polyline-04.ts";
import { polyline05 } from "../packages/core/src/providers/data/polyline-05.ts";
import { polyline07 } from "../packages/core/src/providers/data/polyline-07.ts";
import { polyline08 } from "../packages/core/src/providers/data/polyline-08.ts";

const key = process.env.AMAP_WEB_KEY?.trim() ?? "";
const args = process.argv.slice(2);
const companyArg = args.find((a) => a.startsWith("--company="))?.split("=")[1] ?? "all";
const ONLY_CHANGED = args.includes("--only-changed");
const CHANGED_DIR = args.find((a) => a.startsWith("--changed-dir="))?.split("=")[1] ?? ".tmp/coord-scan";

const COORDS: Record<string, Record<string, { lng: number; lat: number }>> = {
  "04": stationCoords04.stations ?? {},
  "07": stationCoords07.stations ?? {},
  "08": stationCoords08.stations ?? {},
  "05": xiuningStationCoords.stations ?? {},
};

const BASE: Record<string, Record<string, Array<[number, number]>>> = {
  "04": polyline04,
  "05": polyline05,
  "07": polyline07,
  "08": polyline08,
};

/** 增量模式下该次要重绘的方向键；null 表示全量重建 */
function changedKeys(company: string): Set<string> | null {
  if (!ONLY_CHANGED) return null;
  const path = resolve(process.cwd(), `${CHANGED_DIR}/changed-${company}.json`);
  if (!existsSync(path)) {
    console.log(`[${company}] 增量：${path} 不存在，本次不重绘`);
    return new Set();
  }
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { redrawLines?: string[] };
  return new Set((manifest.redrawLines ?? []).filter((k) => k.startsWith(`${company}:`)));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 一次驾车规划（origin/waypoints/destination），返回 polyline 点串 */
async function fetchWithRetry(url: string): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(15000) });
    } catch (error) {
      lastError = error;
      await sleep(attempt * 1200);
    }
  }
  throw lastError;
}

/** 抽稀 + 保留 5 位小数（约 1m），压缩数据体积 */
function simplify(points: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i += 3) {
    const [lng, lat] = points[i]!;
    out.push([Number(lng.toFixed(5)), Number(lat.toFixed(5))]);
  }
  const last = points[points.length - 1];
  if (last && (out.at(-1)?.[0] !== last[0] || out.at(-1)?.[1] !== last[1])) {
    out.push([Number(last[0].toFixed(5)), Number(last[1].toFixed(5))]);
  }
  return out;
}

/**
 * 一次驾车规划：网络异常和「非 1 但可重试」的响应（限频、偶发 ENGINE 错）都退避重试。
 * 一段失败会让整条线路的走向作废，所以这里必须尽力；只有日配额耗尽（10044）才直接放弃，重试无意义。
 */
async function planSegmentOnce(
  url: string,
): Promise<{ ok: true; points: Array<[number, number]> } | { ok: false; quotaDead: boolean }> {
  const json = (await (await fetchWithRetry(url)).json()) as {
    status?: string;
    infocode?: string;
    route?: { paths?: Array<{ steps?: Array<{ polyline?: string }> }> };
  };
  if (json.status !== "1") return { ok: false, quotaDead: json.infocode === "10044" };
  const path = json.route?.paths?.[0];
  if (!path) return { ok: false, quotaDead: false };
  const result: Array<[number, number]> = [];
  for (const step of path.steps ?? []) {
    for (const pair of (step.polyline ?? "").split(";")) {
      const [lng, lat] = pair.split(",").map(Number);
      if (Number.isFinite(lng) && Number.isFinite(lat)) result.push([lng!, lat!]);
    }
  }
  return result.length >= 2 ? { ok: true, points: simplify(result) } : { ok: false, quotaDead: false };
}

async function planSegment(points: Array<{ lng: number; lat: number }>): Promise<Array<[number, number]> | null> {
  const origin = points[0]!;
  const destination = points[points.length - 1]!;
  const waypoints = points.slice(1, -1).map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const url =
    "https://restapi.amap.com/v3/direction/driving?key=" +
    encodeURIComponent(key) +
    `&origin=${origin.lng.toFixed(6)},${origin.lat.toFixed(6)}` +
    `&destination=${destination.lng.toFixed(6)},${destination.lat.toFixed(6)}` +
    (waypoints !== "" ? `&waypoints=${encodeURIComponent(waypoints)}` : "") +
    "&extensions=base&strategy=0";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await planSegmentOnce(url);
    if (res.ok) return res.points;
    if (res.quotaDead) return null;
    await sleep(attempt * 2500);
  }
  return null;
}

async function buildLinePolyline(stations: Array<{ name: string; seq: number }>): Promise<Array<[number, number]> | null> {
  const coords = stations
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((station) => ({ ...station, point: COORDS[currentCompany]?.[station.name] }))
    // {0,0} 是「未能可靠定位」的占位，喂给高德会让整段规划失败（也会把线拽到几内亚湾），必须剔除
    .filter(
      (station): station is { name: string; seq: number; point: { lng: number; lat: number } } =>
        station.point !== undefined && station.point.lng !== 0 && station.point.lat !== 0,
    );
  if (coords.length < 2) return null;
  const chunkSize = 16; // 途经点上限
  const result: Array<[number, number]> = [];
  for (let start = 0; start < coords.length - 1; start += chunkSize) {
    const slice = coords.slice(start, Math.min(start + chunkSize + 1, coords.length));
    if (slice.length < 2) break;
    const planned = await planSegment(slice.map((s) => s.point));
    if (planned === null) return null;
    result.push(...planned);
  }
  return result.length >= 2 ? simplify(result) : null;
}

let currentCompany = "";

async function main() {
  if (key === "") throw new Error("缺少 AMAP_WEB_KEY");
  const companies = companyArg === "all" ? ["04", "05", "07", "08"] : [companyArg];
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };

  for (const company of companies) {
    currentCompany = company;
    const targets = changedKeys(company);
    // 增量：从现有表起步，只覆盖被点名的方向；全量：从空表重建
    const output: Record<string, Array<[number, number]>> = targets ? { ...BASE[company] } : {};
    let planned = 0;
    let skipped = 0;
    let dropped = 0;
    let requestCount = 0;

    /** 重绘一个方向；targets 非空时未在名单里的方向直接跳过（不调高德） */
    const redraw = async (lineKey: string, stations: Array<{ name: string; seq: number }>) => {
      if (targets !== null && !targets.has(lineKey)) return;
      if (stations.length < 2) {
        if (lineKey in output) {
          delete output[lineKey];
          dropped++;
        } else skipped++;
        return;
      }
      const poly = await buildLinePolyline(stations);
      if (poly !== null) {
        output[lineKey] = poly;
        planned++;
      } else if (lineKey in output) {
        delete output[lineKey];
        dropped++;
      } else skipped++;
      if (++requestCount % 20 === 0) console.log(`[${company}] 已重绘 ${planned} / 失败 ${skipped} / 移除 ${dropped}`);
      await sleep(900);
    };

    if (company === "05") {
      const baseUrl = getCompanyMeta("05")?.baseUrl;
      if (!baseUrl) throw new Error("companies.ts 里没有 05 的 baseUrl");
      const adapter = createXiuning05Adapter({ company: "05", baseUrl });
      const dirs = new Map<string, Set<number>>();
      if (targets !== null) {
        for (const lineKey of targets) {
          const [, nativeId, direction] = lineKey.split(":");
          if (nativeId === undefined || direction === undefined) continue;
          const set = dirs.get(nativeId) ?? new Set<number>();
          set.add(Number(direction));
          dirs.set(nativeId, set);
        }
      } else {
        for (const line of await adapter.listLines(ctx)) {
          const set = dirs.get(line.nativeId) ?? new Set<number>();
          set.add(line.direction);
          dirs.set(line.nativeId, set);
        }
      }
      for (const [nativeId, set] of dirs) {
        for (const direction of set) {
          const detail = await adapter.getLine(nativeId, direction as 0 | 1, ctx).catch(() => null);
          if (!detail) continue;
          await redraw(`${company}:${nativeId}:${direction}`, detail.stations.map((s) => ({ name: s.name, seq: s.seq })));
        }
      }
    } else {
      const dump = JSON.parse(readFileSync(resolve(process.cwd(), `stations-dump-${company}.json`), "utf8")) as {
        lines: Array<{ nativeId: string; name: string; directions: number[]; stations: Array<{ name: string; seq: number; direction: number }> }>;
      };
      for (const line of dump.lines) {
        for (const direction of line.directions) {
          const stations = line.stations.filter((s) => s.direction === direction);
          await redraw(`${company}:${line.nativeId}:${direction}`, stations);
        }
      }
    }

    const module = `/**
 * ${company} 线路走向（高德驾车路径规划生成，运行时零地图调用；由 scripts/build-polylines.ts 生成，勿手改）。
 * 仅用于展示线路走向，不代表真实公交行驶路径。
 */
export const polyline${company}: Record<string, Array<[number, number]>> = {
${Object.entries(output)
  .map(([k, pts]) => `  ${JSON.stringify(k)}: ${JSON.stringify(pts)},`)
  .join("\n")}
};
`;
    const outPath = resolve(process.cwd(), `packages/core/src/providers/data/polyline-${company}.ts`);
    writeFileSync(outPath, module, "utf8");
    const preserved = targets !== null ? Object.keys(output).length - planned : 0;
    console.log(
      `[${company}] 写入 ${outPath}：重绘 ${planned} 条，规划失败 ${skipped} 条，移除 ${dropped} 条` +
        (preserved > 0 ? `，保留未变动 ${preserved} 条` : ""),
    );
  }
}

await main();
