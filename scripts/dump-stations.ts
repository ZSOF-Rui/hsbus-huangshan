/**
 * 抓取某家公司的「全部线路 + 站点名」到 JSON，供离线地理编码使用。
 *
 * 用途：04/07/08 这类源站在部分网络下不可达时，让能访问源站的机器跑一次，
 * 把站名交给能访问高德的机器跑 `geocode-from-dump.ts`（下一步），生成坐标表。
 *
 * 用法（在能访问源站的机器上）：
 *   node scripts\dump-stations.ts --company=07
 *   node scripts\dump-stations.ts --company=04 --out=.tmp/stations-04.json
 *
 * 输出：`stations-dump-<company>.json`
 *   { company, generatedAt, lines: [{ nativeId, name, directions:[0,1], stations:[{name,seq,direction}] }],
 *     stationNames: ["..."] }
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import type { CompanyId } from "../packages/core/src/types.ts";
import { createHengyuAdapter } from "../packages/core/src/providers/hengyu.ts";
import { createGuolang07Adapter } from "../packages/core/src/providers/guolang07.ts";
import { createXiuning05Adapter } from "../packages/core/src/providers/xiuning05.ts";

const args = process.argv.slice(2);
const companyArg = args.find((a) => a.startsWith("--company="))?.split("=")[1] ?? "";
const outArg = args.find((a) => a.startsWith("--out="))?.split("=")[1];

// 源站地址只认 companies.ts（唯一事实来源）；本脚本不再手抄一份，避免再次配错
import { getCompanyMeta } from "../packages/core/src/companies.ts";

function createAdapter(company: CompanyId) {
  if (!["04", "05", "07", "08"].includes(company)) {
    throw new Error(`不支持的公司：${company}（仅支持 04/05/07/08）`);
  }
  const meta = getCompanyMeta(company);
  const baseUrl = meta?.baseUrl;
  if (!baseUrl) throw new Error(`companies.ts 里 ${company} 没有 baseUrl`);
  if (company === "04" || company === "08") return createHengyuAdapter({ company, baseUrl });
  if (company === "07") return createGuolang07Adapter({ company, baseUrl });
  return createXiuning05Adapter({ company, baseUrl });
}

async function main(): Promise<void> {
  const company = companyArg as CompanyId;
  if (!company) {
    console.error("用法：node scripts\\dump-stations.ts --company=04|07|08 [--out=路径]");
    process.exit(1);
  }
  const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
  const adapter = createAdapter(company);
  console.log(`[${company}] 拉取线路列表…`);
  const lines = await adapter.listLines(ctx);
  const uniq = new Map<string, { nativeId: string; name: string; directions: Set<0 | 1> }>();
  for (const line of lines) {
    const item = uniq.get(line.nativeId) ?? { nativeId: line.nativeId, name: line.name, directions: new Set<0 | 1>() };
    item.directions.add(line.direction);
    uniq.set(line.nativeId, item);
  }
  console.log(`[${company}] ${uniq.size} 条物理线路，开始抓站点…`);

  const output: Array<{
    nativeId: string;
    name: string;
    directions: number[];
    stations: Array<{ name: string; seq: number; direction: number }>;
  }> = [];
  const stationNames = new Set<string>();
  let index = 0;
  for (const line of uniq.values()) {
    index++;
    const stations: Array<{ name: string; seq: number; direction: number }> = [];
    for (const direction of line.directions) {
      const detail = await adapter.getLine(line.nativeId, direction, ctx).catch(() => null);
      if (!detail) continue;
      for (const station of detail.stations) {
        stationNames.add(station.name);
        stations.push({ name: station.name, seq: station.seq, direction });
      }
    }
    output.push({ nativeId: line.nativeId, name: line.name, directions: [...line.directions], stations });
    process.stdout.write(`\r[${company}] ${index}/${uniq.size} ${line.name} (站名累计 ${stationNames.size})`);
  }
  process.stdout.write("\n");

  const file = outArg ?? resolve(process.cwd(), `stations-dump-${company}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      { company, generatedAt: new Date().toISOString(), lines: output, stationNames: [...stationNames] },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  console.log(`写入 ${file}`);
  console.log(`线路 ${output.length} 条，唯一站点名 ${stationNames.size} 个`);
}

await main();
