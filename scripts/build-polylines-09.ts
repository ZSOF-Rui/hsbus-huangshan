/**
 * 09 黄山区线路走向：用站长详情拿站点坐标，再调高德驾车路径规划生成折线。
 * 输出 packages/core/src/providers/data/polyline-09.ts（运行时零地图调用）。
 * 用法：$env:AMAP_WEB_KEY="..."; node scripts\build-polylines-09.ts
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import { getCompanyMeta } from "../packages/core/src/companies.ts";
import { createDiiing09Adapter } from "../packages/core/src/providers/diiing09.ts";

const key = process.env.AMAP_WEB_KEY?.trim() ?? "";
if (key === "") throw new Error("缺少 AMAP_WEB_KEY");
const meta = getCompanyMeta("09");
if (!meta?.baseUrl) throw new Error("companies.ts 缺 09 baseUrl");

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(url: string): Promise<Response> {
  let last: unknown;
  for (let i = 1; i <= 3; i++) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(15000) });
    } catch (error) {
      last = error;
      await sleep(i * 1200);
    }
  }
  throw last;
}

function simplify(points: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i += 3) out.push([Number(points[i]![0].toFixed(5)), Number(points[i]![1].toFixed(5))]);
  const last = points.at(-1);
  if (last) out.push([Number(last[0].toFixed(5)), Number(last[1].toFixed(5))]);
  return out;
}

async function plan(points: Array<{ lng: number; lat: number }>): Promise<Array<[number, number]> | null> {
  const result: Array<[number, number]> = [];
  for (let start = 0; start < points.length - 1; start += 16) {
    const slice = points.slice(start, Math.min(start + 17, points.length));
    if (slice.length < 2) break;
    const origin = slice[0]!;
    const destination = slice[slice.length - 1]!;
    const waypoints = slice.slice(1, -1).map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
    const url =
      "https://restapi.amap.com/v3/direction/driving?key=" +
      encodeURIComponent(key) +
      `&origin=${origin.lng.toFixed(6)},${origin.lat.toFixed(6)}` +
      `&destination=${destination.lng.toFixed(6)},${destination.lat.toFixed(6)}` +
      (waypoints !== "" ? `&waypoints=${encodeURIComponent(waypoints)}` : "") +
      "&extensions=base&strategy=0";
    const json = (await (await fetchWithRetry(url)).json()) as {
      status?: string;
      route?: { paths?: Array<{ steps?: Array<{ polyline?: string }> }> };
    };
    if (json.status !== "1") return null;
    for (const step of json.route?.paths?.[0]?.steps ?? []) {
      for (const pair of (step.polyline ?? "").split(";")) {
        const [lng, lat] = pair.split(",").map(Number);
        if (Number.isFinite(lng) && Number.isFinite(lat)) result.push([lng!, lat!]);
      }
    }
  }
  return result.length >= 2 ? simplify(result) : null;
}

async function main() {
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
  const adapter = createDiiing09Adapter({ company: "09", baseUrl: meta.baseUrl! });
  const lines = await adapter.listLines(ctx);
  const seen = new Set<string>();
  const output: Record<string, Array<[number, number]>> = {};
  let planned = 0;
  let skipped = 0;
  for (const line of lines) {
    const key = `${line.nativeId}:${line.direction}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const detail = await adapter.getLine(line.nativeId, line.direction, ctx).catch(() => null);
    const points = (detail?.stations ?? [])
      .filter((s) => s.point.lng > 0 && s.point.lat > 0)
      .sort((a, b) => a.seq - b.seq)
      .map((s) => s.point);
    const poly = points.length >= 2 ? await plan(points) : null;
    if (poly) {
      output[`09:${line.nativeId}:${line.direction}`] = poly;
      planned++;
    } else skipped++;
    process.stdout.write(`\r[09] ${planned} 条已规划 / 跳过 ${skipped}`);
    await sleep(700);
  }
  process.stdout.write("\n");
  const module = `/**
 * 09 黄山区线路走向（高德驾车路径规划生成，仅展示用；由 scripts/build-polylines-09.ts 生成，勿手改）。
 */
export const polyline09: Record<string, Array<[number, number]>> = {
${Object.entries(output)
  .map(([k, pts]) => `  ${JSON.stringify(k)}: ${JSON.stringify(pts)},`)
  .join("\n")}
};
`;
  const outPath = resolve(process.cwd(), "packages/core/src/providers/data/polyline-09.ts");
  writeFileSync(outPath, module, "utf8");
  console.log(`[09] 写入 ${outPath}：规划 ${planned} 条，跳过 ${skipped} 条`);
}

await main();
