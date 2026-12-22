/**
 * 从 stations-dump-<company>.json 生成两类离线数据（04/07/08）：
 *  1) 站点坐标表（高德 Web服务 POI/地理编码，带行政区/范围校验）
 *  2) 线路起终点表（dump 里的站点顺序，供线路总览在列表页没写起终点时兜底）
 *
 * 用法：
 *   $env:AMAP_WEB_KEY="..."; node scripts\build-data-from-dump.ts --company=04
 *   ... --company=07 / --company=08（可一次 --company=all）
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const key = process.env.AMAP_WEB_KEY?.trim() ?? "";
const args = process.argv.slice(2);
const companyArg = args.find((a) => a.startsWith("--company="))?.split("=")[1] ?? "all";

interface Dump {
  company: string;
  lines: Array<{
    nativeId: string;
    name: string;
    directions: number[];
    stations: Array<{ name: string; seq: number; direction: number }>;
  }>;
  stationNames: string[];
}

const CITY: Record<string, string> = { "04": "歙县", "07": "祁门", "08": "黄山" };
const BBOX: Record<string, [number, number, number, number]> = {
  // lngMin, latMin, lngMax, latMax
  "04": [118.0, 29.4, 118.95, 30.25],
  "07": [117.1, 29.35, 118.1, 30.3],
  "08": [117.1, 29.3, 119.0, 30.5],
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function inBox(company: string, lng: number, lat: number): boolean {
  const [a, b, c, d] = BBOX[company] ?? [0, 0, 0, 0];
  return lng >= a && lng <= c && lat >= b && lat <= d;
}

async function amapPoi(company: string, name: string) {
  const variants = [...new Set([name, name.replace(/[.。·、，,（）()\s]/g, "")])].filter((v) => v !== "");
  for (const variant of variants) {
    const url =
      "https://restapi.amap.com/v3/place/text?key=" +
      encodeURIComponent(key) +
      "&keywords=" +
      encodeURIComponent(variant) +
      "&city=" +
      encodeURIComponent(CITY[company] ?? "") +
      "&citylimit=true&offset=5&page=1&extensions=base&types=" +
      encodeURIComponent("公交车站");
    const json = (await (await fetch(url)).json()) as { status?: string; pois?: Array<Record<string, unknown>> };
    if (json.status !== "1") continue;
    for (const poi of json.pois ?? []) {
      const [lngT, latT] = String(poi.location ?? "").split(",");
      const lng = Number(lngT);
      const lat = Number(latT);
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || !inBox(company, lng, lat)) continue;
      const district = `${String(poi.adname ?? "")}${String(poi.cityname ?? "")}`;
      const okDistrict = district === "" || /休宁|黄山|歙县|祁门|徽州/.test(district);
      if (!okDistrict) continue;
      const target = variant.replace(/\s+/g, "");
      const poiName = String(poi.name ?? "").replace(/\s+/g, "");
      if (!poiName.includes(target) && !target.includes(poiName)) continue;
      return { lng, lat, kind: "poi" as const };
    }
  }
  return null;
}

async function amapGeocode(company: string, name: string) {
  const url =
    "https://restapi.amap.com/v3/geocode/geo?key=" +
    encodeURIComponent(key) +
    "&address=" +
    encodeURIComponent(name) +
    "&city=" +
    encodeURIComponent(CITY[company] ?? "");
  const json = (await (await fetch(url)).json()) as {
    status?: string;
    geocodes?: Array<{ location?: string; city?: string; district?: string; adcode?: string }>;
  };
  if (json.status !== "1") return null;
  const g = json.geocodes?.[0];
  const [lngT, latT] = String(g?.location ?? "").split(",");
  const lng = Number(lngT);
  const lat = Number(latT);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !inBox(company, lng, lat)) return null;
  const d = `${g?.city ?? ""}${g?.district ?? ""}`;
  if (d !== "" && !/黄山|歙县|祁门|休宁|徽州/.test(d)) return null;
  return { lng, lat, kind: "geocode" as const };
}

async function main() {
  const companies = companyArg === "all" ? ["04", "07", "08"] : [companyArg];
  for (const company of companies) {
    if (!key) throw new Error("缺少 AMAP_WEB_KEY");
    const file = resolve(process.cwd(), `stations-dump-${company}.json`);
    const dump = JSON.parse(readFileSync(file, "utf8")) as Dump;
    console.log(`[${company}] 线路 ${dump.lines.length}，站名 ${dump.stationNames.length}`);

    // 1) 起终点表：缺失方向用另一方向反推（终点↔起点），避免列表页显示「未知」
    const lineEnds: Record<string, { start: string; end: string }> = {};
    for (const line of dump.lines) {
      for (const direction of line.directions) {
        const seqs = line.stations.filter((s) => s.direction === direction).sort((a, b) => a.seq - b.seq);
        if (seqs.length === 0) continue;
        lineEnds[`${company}:${line.nativeId}:${direction}`] = {
          start: seqs[0]!.name,
          end: seqs[seqs.length - 1]!.name,
        };
      }
    }
    for (const line of dump.lines) {
      const key0 = `${company}:${line.nativeId}:0`;
      const key1 = `${company}:${line.nativeId}:1`;
      const a = lineEnds[key0];
      const b = lineEnds[key1];
      if (a && !b) lineEnds[key1] = { start: a.end, end: a.start };
      if (b && !a) lineEnds[key0] = { start: b.end, end: b.start };
    }

    // 2) 坐标
    const oldCoordsPath = resolve(process.cwd(), `packages/core/src/providers/data/dump-${company}.ts`);
    let existing: Record<string, { lng: number; lat: number }> = {};
    try {
      const mod = (await import(oldCoordsPath + "?t=" + Date.now())) as {
        stationCoords?: Record<string, { lng: number; lat: number }>;
      };
      existing = mod.stationCoords ?? {};
    } catch {
      /* 首次生成没有旧数据 */
    }
    const coords: Record<string, { lng: number; lat: number }> = { ...existing };
    const pending = dump.stationNames.filter((n) => !coords[n]);
    console.log(`[${company}] 待地理编码 ${pending.length} / ${dump.stationNames.length}`);
    const batch = 3;
    for (let i = 0; i < pending.length; i += batch) {
      await Promise.all(
        pending.slice(i, i + batch).map(async (name) => {
          try {
            const hit = (await amapPoi(company, name)) ?? (await amapGeocode(company, name));
            if (hit) coords[name] = { lng: hit.lng, lat: hit.lat };
          } catch {
            /* 单站失败不阻塞 */
          }
        }),
      );
      if (i % 60 === 0) console.log(`[${company}] ${i}/${pending.length}，已有坐标 ${Object.keys(coords).length}`);
      await sleep(1000);
    }

    const module = `/**
 * ${company} 站点坐标 + 线路起终点（由 scripts/build-data-from-dump.ts 从 stations-dump-${company}.json 生成，勿手改）。
 * 坐标：高德 Web服务 POI/地理编码（GCJ-02）；起终点：dump 站点顺序。
 */
import type { StationCoordFile } from "../station-coords.ts";

export const stationCoords${company}: StationCoordFile = {
  generatedAt: ${JSON.stringify(new Date().toISOString())},
  source: "amap-web-service-geocode",
  stations: {
${Object.entries(coords)
  .map(([n, p]) => `    ${JSON.stringify(n)}: { lng: ${p.lng}, lat: ${p.lat} },`)
  .join("\n")}
  },
};

export const lineEnds${company}: Record<string, { start: string; end: string }> = {
${Object.entries(lineEnds)
  .map(([k, v]) => `  ${JSON.stringify(k)}: { start: ${JSON.stringify(v.start)}, end: ${JSON.stringify(v.end)} },`)
  .join("\n")}
};
`;
    writeFileSync(oldCoordsPath, module, "utf8");
    console.log(`[${company}] 写入 ${oldCoordsPath}，坐标 ${Object.keys(coords).length}，起终点 ${Object.keys(lineEnds).length}`);
  }
}

await main();
