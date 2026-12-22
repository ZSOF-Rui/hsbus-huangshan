/**
 * 补全某公司 dump 数据里缺失的「线路起终点」：直接在能访问源站时拉每线详情（仅缺的），
 * 原地更新 providers/data/dump-<company>.ts 里的 lineEnds 表（不重跑地理编码）。
 *
 * 用法：node scripts/fill-line-ends.ts --company=04
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { MemoryTtlCache } from "../packages/core/src/cache.ts";
import { globalFetch } from "../packages/core/src/fetch-types.ts";
import type { AdapterContext } from "../packages/core/src/adapter.ts";
import type { CompanyId } from "../packages/core/src/types.ts";
import { getCompanyMeta } from "../packages/core/src/companies.ts";
import { createHengyuAdapter } from "../packages/core/src/providers/hengyu.ts";

const args = process.argv.slice(2);
const company = (args.find((a) => a.startsWith("--company="))?.split("=")[1] ?? "") as CompanyId;
if (!company) throw new Error("用法：node scripts/fill-line-ends.ts --company=04");

const dataPath = resolve(process.cwd(), `packages/core/src/providers/data/dump-${company}.ts`);
const text = readFileSync(dataPath, "utf8");

// 现有 lineEnds（文本解析，避免动态 import 失败）
const ends = new Map<string, { start: string; end: string }>();
const block = /export const lineEnds\d+: Record<string, \{ start: string; end: string \}> = \{([\s\S]*?)\n\};/.exec(text);
for (const m of (block?.[1] ?? "").matchAll(/"([^"]+)": \{ start: "((?:[^"\\]|\\.)*)", end: "((?:[^"\\]|\\.)*)" \},/g)) {
  ends.set(m[1]!, { start: JSON.parse(`"${m[2]}"`), end: JSON.parse(`"${m[3]}"`) });
}
console.log(`[${company}] 现有起终点 ${ends.size} 条`);

const meta = getCompanyMeta(company);
if (!meta?.baseUrl) throw new Error("companies.ts 缺 baseUrl");
const adapter = createHengyuAdapter({ company, baseUrl: meta.baseUrl });
const ctx: AdapterContext = { fetch: globalFetch, now: () => Date.now(), cache: new MemoryTtlCache() };
const lines = await adapter.listLines(ctx);
const uniq = new Map<string, string>();
for (const line of lines) if (!uniq.has(line.nativeId)) uniq.set(line.nativeId, line.name);

let fetched = 0;
for (const [nativeId, name] of uniq) {
  const need = [0, 1].some((dir) => !ends.has(`${company}:${nativeId}:${dir}`));
  if (!need) continue;
  for (const direction of [0, 1] as const) {
    const key = `${company}:${nativeId}:${direction}`;
    if (ends.has(key)) continue;
    try {
      const detail = await adapter.getLine(nativeId, direction, ctx);
      const first = detail.stations[0]?.name;
      const last = detail.stations.at(-1)?.name;
      if (first && last) {
        ends.set(key, { start: first, end: last });
        console.log(`  ${name} d${direction}: ${first} → ${last}`);
      }
    } catch {
      /* 单线失败忽略 */
    }
  }
  fetched++;
}
console.log(`[${company}] 补了 ${fetched} 条线路，现共 ${ends.size} 条起终点`);

const entries = [...ends.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([k, v]) => `  ${JSON.stringify(k)}: { start: ${JSON.stringify(v.start)}, end: ${JSON.stringify(v.end)} },`)
  .join("\n");
const newBlock = `export const lineEnds${company}: Record<string, { start: string; end: string }> = {\n${entries}\n};`;
if (!block) throw new Error("未找到 lineEnds block");
writeFileSync(dataPath, text.slice(0, block.index) + newBlock + text.slice(block.index + block[0].length), "utf8");
console.log(`[${company}] 已写回 ${dataPath}`);
