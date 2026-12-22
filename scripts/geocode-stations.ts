/**
 * 05 休宁站点坐标补全管线（离线跑一次，结果内置到仓库）。
 *
 * 前置：申请一把高德「Web服务」key（注意不是「Web端(JS API)」key）：
 *   https://console.amap.com/dev/key/app  → 新建 key → 服务平台选「Web服务」
 *
 * 用法（PowerShell）：
 *   $env:AMAP_WEB_KEY="你的Web服务key"
 *   node scripts\geocode-stations.ts                 # 抓 05 全部站点名 → 高德 POI 地理编码 → 写 JSON
 *   node scripts\geocode-stations.ts --dry-run       # 只抓站名并打印，不调高德、不写文件
 *   node scripts\geocode-stations.ts --limit=20      # 先试 20 个站
 *
 * 产物：packages/core/src/providers/data/xiuning-station-coords.json
 *   之后重新构建（pnpm build:web / 起服务）即可让 05 站点在地图上有坐标。
 *
 * 说明：
 * - 优先用 POI 搜索（types=公交车站）精度更高；失败再退化到地理编码 /v3/geocode/geo。
 * - QPS 限制：个人 key 通常 3 次/秒，脚本默认每次请求间隔 350ms，可 --delay 调整。
 * - 只写站名与坐标，不把 key 写进产物；同名站只取第一次命中。
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import { createXiuning05Adapter } from "../packages/core/src/providers/xiuning05.ts";
import type { StationCoordFile } from "../packages/core/src/providers/station-coords.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = resolve(__dirname, "../packages/core/src/providers/data/xiuning-station-coords.ts");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitArg = args.find((a) => a.startsWith("--limit="))?.split("=")[1];
const delayArg = args.find((a) => a.startsWith("--delay="))?.split("=")[1];
const limit = limitArg ? Number(limitArg) : Infinity;
const delayMs = delayArg ? Number(delayArg) : 1000;
const key = process.env.AMAP_WEB_KEY?.trim() ?? "";

const CITY = "休宁";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchStationNames(): Promise<string[]> {
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
  const adapter = createXiuning05Adapter({ company: "05", baseUrl: "http://wx.xiuningpublictransport.com" });
  const lines = await adapter.listLines(ctx);
  const seen = new Set<string>();
  const names: string[] = [];
  for (const line of lines) {
    if (seen.has(line.nativeId)) continue;
    seen.add(line.nativeId);
    const detail = await adapter.getLine(line.nativeId, 0, ctx).catch(() => null);
    if (!detail) continue;
    for (const station of detail.stations) {
      if (!names.includes(station.name)) names.push(station.name);
    }
    process.stdout.write(`\r抓取线路 ${seen.size}/${lines.filter((l, i, arr) => arr.findIndex((x) => x.nativeId === l.nativeId) === i).length} ...`);
  }
  process.stdout.write("\n");
  return names;
}

interface AmapPoi {
  name?: string;
  location?: string;
  address?: string;
  adname?: string;
  cityname?: string;
}

/**
 * 休宁县大致范围（含黄山市屯溪西侧）；高德对同名/模糊站名可能返回外省结果，
 * 不在这个框里的坐标一律丢弃（宁缺毋滥）。
 */
function inXiuningArea(lng: number, lat: number): boolean {
  return lng >= 117.7 && lng <= 118.75 && lat >= 29.45 && lat <= 30.25;
}

async function amapPoi(name: string): Promise<{ lng: number; lat: number; kind: string; address?: string } | null> {
  // 站名常带「.」「（）」等标点，高德 POI 搜不到时去掉标点再试一次
  const variants = [...new Set([name, name.replace(/[.。·、，,（）()\s]/g, "")])].filter((item) => item !== "");
  for (const variant of variants) {
    const url =
      "https://restapi.amap.com/v3/place/text?key=" +
      encodeURIComponent(key) +
      "&keywords=" +
      encodeURIComponent(variant) +
      "&city=" +
      encodeURIComponent(CITY) +
      "&citylimit=true&offset=5&page=1&extensions=base&types=" +
      encodeURIComponent("公交车站");
    const response = await fetch(url);
    const json = (await response.json()) as { status?: string; info?: string; pois?: AmapPoi[] };
    if (json.status !== "1") continue;
    for (const poi of json.pois ?? []) {
      const location = poi.location ?? "";
      const [lngText, latText] = location.split(",");
      const lng = Number(lngText);
      const lat = Number(latText);
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng <= 0 || lat <= 0) continue;
      if (!inXiuningArea(lng, lat)) continue;
      const district = `${poi.adname ?? ""}${poi.cityname ?? ""}`;
      if (district !== "" && !district.includes("休宁") && !district.includes("黄山")) continue;
      // 站名要能对上（高德可能返回相近地点）；允许包含关系，避免把“客运中心”错配到“客运中心(东)”
      const poiName = (poi.name ?? "").replace(/\s+/g, "");
      const target = variant.replace(/\s+/g, "");
      if (!poiName.includes(target) && !target.includes(poiName)) continue;
      return { lng, lat, kind: "poi", ...(poi.address ? { address: poi.address } : {}) };
    }
  }
  return null;
}

async function amapGeocode(name: string): Promise<{ lng: number; lat: number; kind: string } | null> {
  const url =
    "https://restapi.amap.com/v3/geocode/geo?key=" +
    encodeURIComponent(key) +
    "&address=" +
    encodeURIComponent(name) +
    "&city=" +
    encodeURIComponent(CITY);
  const response = await fetch(url);
  const json = (await response.json()) as {
    status?: string;
    geocodes?: Array<{ location?: string; level?: string; city?: string; district?: string; adcode?: string }>;
  };
  if (json.status !== "1") return null;
  const geocode = json.geocodes?.[0];
  const location = geocode?.location ?? "";
  const [lngText, latText] = location.split(",");
  const lng = Number(lngText);
  const lat = Number(latText);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng <= 0 || lat <= 0) return null;
  if (!inXiuningArea(lng, lat)) return null;
  const district = `${geocode?.city ?? ""}${geocode?.district ?? ""}`;
  if (district !== "" && !district.includes("休宁") && !district.includes("黄山")) return null;
  if (district === "" && geocode?.adcode !== undefined && !String(geocode.adcode).startsWith("3410")) return null;
  return { lng, lat, kind: "geocode" };
}

async function readExisting(): Promise<StationCoordFile> {
  try {
    const mod = (await import(pathToFileURL(OUT_FILE).href + "?t=" + Date.now())) as {
      xiuningStationCoords?: StationCoordFile;
    };
    return mod.xiuningStationCoords ?? { stations: {} };
  } catch {
    return { stations: {} };
  }
}

function renderModule(file: StationCoordFile): string {
  const entries = Object.entries(file.stations ?? {});
  const header = `/**
 * 05 休宁站点坐标表（自动生成，勿手改 —— 改由 scripts/geocode-stations.ts 重新生成）。
 *
 * 生成时间：${file.generatedAt ?? ""}
 * 来源：${file.source ?? ""}（高德 Web服务 POI/地理编码，坐标系 GCJ-02）
 */
import type { StationCoordFile } from "../station-coords.ts";

export const xiuningStationCoords: StationCoordFile = {
  generatedAt: ${JSON.stringify(file.generatedAt ?? null)},
  source: ${JSON.stringify(file.source ?? "")},
  city: ${JSON.stringify(file.city ?? "休宁县")},
  stations: {
${entries.map(([name, coord]) => `    ${JSON.stringify(name)}: { lng: ${coord.lng}, lat: ${coord.lat} },`).join("\n")}
  },
};
`;
  return header;
}

async function main(): Promise<void> {
  console.log("抓取休宁（05）全部站点名…");
  const names = await fetchStationNames();
  const targets = names.slice(0, Number.isFinite(limit) ? limit : names.length);
  console.log(`站点名 ${names.length} 个，本次处理 ${targets.length} 个`);
  if (dryRun) {
    console.log(targets.slice(0, 60).join("、"));
    if (targets.length > 60) console.log("…");
    return;
  }
  if (key === "") {
    console.error("缺少高德 Web服务 key：先设置 $env:AMAP_WEB_KEY=\"...\"（服务平台必须选「Web服务」）");
    process.exitCode = 1;
    return;
  }

  const existing = await readExisting();
  const stations: Record<string, { lng: number; lat: number }> = { ...(existing.stations ?? {}) };
  let poiHits = 0;
  let geocodeHits = 0;
  const missed: string[] = [];

  // 并发 3 个/批、每批间隔 delayMs（个人 key 常见 3 次/秒限制）；每 60 个落盘一次防中断丢失
  const batchSize = 3;
  const pending = targets.filter((name) => !stations[name]);
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (name) => {
        let hit: { lng: number; lat: number; kind: string } | null = null;
        try {
          hit = await amapPoi(name);
          if (!hit) hit = await amapGeocode(name);
        } catch (error) {
          console.warn(`[${i + 1}] ${name} 请求失败：${(error as Error).message}`);
        }
        if (hit) {
          stations[name] = { lng: hit.lng, lat: hit.lat };
          if (hit.kind === "poi") poiHits++;
          else geocodeHits++;
          console.log(`[${i + 1}/${pending.length}] ${name} -> ${hit.lng},${hit.lat} (${hit.kind})`);
        } else {
          missed.push(name);
          console.log(`[${i + 1}/${pending.length}] ${name} 未命中`);
        }
      }),
    );
    if (i > 0 && i % 60 === 0) {
      writeFileSync(
        OUT_FILE,
        renderModule({
          generatedAt: new Date().toISOString(),
          source: "amap-web-service-geocode",
          city: "休宁县",
          stations,
        }),
        "utf8",
      );
    }
    await sleep(delayMs);
  }

  const output: StationCoordFile = {
    generatedAt: new Date().toISOString(),
    source: "amap-web-service-geocode",
    city: "休宁县",
    stations,
  };
  mkdirSync(dirname(OUT_FILE), { recursive: true });
  writeFileSync(OUT_FILE, renderModule(output), "utf8");

  console.log("");
  console.log(`写入 ${OUT_FILE}`);
  console.log(`命中：POI ${poiHits} + 地理编码 ${geocodeHits}；累计 ${Object.keys(stations).length} 个站有坐标；未命中 ${missed.length} 个`);
  if (missed.length > 0) {
    console.log("未命中站点（可改 `--delay` 重试，或人工补表）：");
    console.log(missed.join("、"));
  }
}

await main();
