#!/usr/bin/env node
/// hsbus 线上探针：走统一适配器，把全部 live 源真实跑一遍，输出统一模型下的数据摘要。
/// 用途：① 验证适配器在真实源站上能跑通；② 白天复验实时字段；③ 源站改版时快速定位。
///
/// 用法：
///   node scripts/probe-live.ts                          # 全部 live 源（直连）
///   node scripts/probe-live.ts --company=01             # 只探某一家
///   node scripts/probe-live.ts --verbose                # 把每一步的原始数据写进报告
///   node scripts/probe-live.ts --proxy=http://127.0.0.1:7890
///                                                       # 走系统代理（07 祁门在部分网络需代理）
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMPANIES,
  MemoryTtlCache,
  createRegistry,
  globalFetch,
  isValidPoint,
} from "@hsbus/core";
import type { AdapterContext, BusAdapter, CompanyId, LineSummary } from "@hsbus/core";

import { createProxyFetch } from "./http-proxy.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPORT_DIR = resolve(__dirname, "..", "reports");

interface StepReport {
  step: string;
  ok: boolean;
  ms: number;
  detail?: string;
  error?: string;
  data?: unknown;
}

interface CompanyReport {
  company: CompanyId;
  short: string;
  ok: boolean;
  steps: StepReport[];
}

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith("--company="))?.split("=")[1];
const proxyUrl = args.find((a) => a.startsWith("--proxy="))?.split("=")[1];
const verbose = args.includes("--verbose");

/** 站点搜索用哪条关键词：不同公司覆盖的城区不同，用当地真实站名 */
const STATION_KEYWORD: Partial<Record<CompanyId, string>> = {
  "05": "齐云山",
  "07": "客运中心",
};

function summarizeLines(lines: LineSummary[]): string {
  if (lines.length === 0) return "0 条（空）";
  const names = [...new Set(lines.map((l) => l.name))].slice(0, 6).join("、");
  return `${lines.length} 条 summary（${new Set(lines.map((l) => l.nativeId)).size} 条线路），如 ${names}`;
}

async function step<T>(report: StepReport[], name: string, run: () => Promise<T>): Promise<T | undefined> {
  const startedAt = Date.now();
  try {
    const value = await run();
    const ms = Date.now() - startedAt;
    report.push({ step: name, ok: true, ms, ...(verbose ? { data: value } : {}) });
    return value;
  } catch (error) {
    const ms = Date.now() - startedAt;
    report.push({ step: name, ok: false, ms, error: (error as Error)?.message ?? String(error) });
    return undefined;
  }
}

async function probeCompany(
  company: CompanyId,
  adapter: BusAdapter,
  ctx: AdapterContext,
): Promise<CompanyReport> {
  const meta = COMPANIES.find((c) => c.id === company)!;
  const steps: StepReport[] = [];
  const report: CompanyReport = { company, short: meta.short, ok: false, steps };

  const lines = await step(steps, "listLines", () => adapter.listLines(ctx));
  if (lines) {
    step(steps, "listLines.summary", async () => summarizeLines(lines));
    // 只保证有一行输出：直接写 detail 更好读
    steps[steps.length - 1]!.detail = summarizeLines(lines);
  }

  const first = lines?.[0];
  if (first) {
    const detail = await step(steps, `getLine(${first.nativeId}/${first.direction})`, () =>
      adapter.getLine(first.nativeId, first.direction, ctx),
    );
    if (detail) {
      steps[steps.length - 1]!.detail =
        `${detail.stations.length} 站，轨迹点 ${detail.polyline.length}，` +
        `${detail.startStation ?? "?"} → ${detail.endStation ?? "?"}`;
      const bad = detail.stations.filter((s) => !isValidPoint(s.point)).length;
      if (bad > 0) steps[steps.length - 1]!.detail += `（${bad} 站无坐标）`;
    }
    if (meta.supports.vehicles) {
      const vehicles = await step(steps, `getVehicles(${first.nativeId}/${first.direction})`, () =>
        adapter.getVehicles(first.nativeId, first.direction, ctx),
      );
      if (vehicles) steps[steps.length - 1]!.detail = `${vehicles.length} 辆在途`;
    }
  }

  if (meta.supports.stationSearch && adapter.searchStations) {
    const keyword = STATION_KEYWORD[company] ?? "火车站";
    const stations = await step(steps, `searchStations(${keyword})`, () => adapter.searchStations!(keyword, ctx));
    if (stations) steps[steps.length - 1]!.detail = `${stations.length} 个站点`;
  }

  if (meta.supports.arrivals && adapter.getStationArrivals && first) {
    const station = (await adapter.getLine(first.nativeId, first.direction, ctx).catch(() => undefined))?.stations[0];
    if (station) {
      const result = await step(steps, `getStationArrivals(${station.nativeId})`, () =>
        adapter.getStationArrivals!(station.nativeId, ctx),
      );
      if (result) steps[steps.length - 1]!.detail = `在车 ${result.vehicles.length}，到站 ${result.arrivals.length}`;
    }
  }

  report.ok = steps.every((s) => s.ok || s.step.endsWith(".summary"));
  return report;
}

async function main(): Promise<void> {
  const fetchImpl = proxyUrl ? createProxyFetch(proxyUrl) : globalFetch;
  const registry = createRegistry({ fetchImpl });
  const cache = new MemoryTtlCache();
  const ctx: AdapterContext = { fetch: fetchImpl, now: () => Date.now(), cache };

  const reports: CompanyReport[] = [];
  const startedAt = new Date().toISOString();
  console.log(`\n=== hsbus 线上探针 ${startedAt} ===`);
  if (proxyUrl) console.log(`代理：${proxyUrl}（仅 http:// 目标走代理，https 直连）`);
  console.log(`可用源：${[...registry.keys()].join(", ")}\n`);

  for (const [company, adapter] of registry) {
    if (only && company !== only) continue;
    if (verbose) console.log(`--- ${company} ${adapter.meta.short} ---`);
    const report = await probeCompany(company, adapter, ctx).catch((error: Error) => ({
      company,
      short: adapter.meta.short,
      ok: false,
      steps: [{ step: "probe", ok: false, ms: 0, error: error.message }] as StepReport[],
    }));
    reports.push(report);
    for (const s of report.steps) {
      const mark = s.ok ? "✔" : "✘";
      const timing = `${s.ms}ms`.padStart(7);
      console.log(`${mark} [${company}] ${s.step.padEnd(38)} ${timing}  ${s.detail ?? s.error ?? ""}`);
    }
    if (verbose) console.log("");
  }

  const totalSteps = reports.reduce((n, r) => n + r.steps.length, 0);
  const failed = reports.reduce((n, r) => n + r.steps.filter((s) => !s.ok).length, 0);
  console.log(`\n合计 ${reports.length} 家 / ${totalSteps} 步，失败 ${failed} 步`);

  // 夜间全部 0 车是正常的；白天若还是 0 要留意线路选择
  const vehicleSteps = reports.flatMap((r) => r.steps.filter((s) => s.step.startsWith("getVehicles") && s.ok));
  if (vehicleSteps.length > 0 && vehicleSteps.every((s) => /^0 辆/.test(s.detail ?? ""))) {
    console.log("提示：所有实时车辆均为 0，当前可能是非运营时段；请在 6:30-19:00 复跑以验证「有车字段」。");
  }

  const report = { startedAt, finishedAt: new Date().toISOString(), only: only ?? "all", reports };
  mkdirSync(REPORT_DIR, { recursive: true });
  const file = resolve(REPORT_DIR, `probe-live-${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2), "utf8");
  console.log(`报告：${file}`);

  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("探针执行失败：", error);
  process.exitCode = 1;
});
