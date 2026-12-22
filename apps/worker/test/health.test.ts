import test from "node:test";
import assert from "node:assert/strict";
import { COMPANIES } from "@hsbus/core";
import type { ApiError } from "@hsbus/core";
import type { HealthDataWithProbe } from "../src/types.ts";
import {
  allLiveFakeAdapters,
  assertMetaShape,
  call,
  makeApp,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/health：返回 9 家公司摘要、no-store、CORS", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<HealthDataWithProbe>(app, "/api/health");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET,OPTIONS");

  const data = okData(body);
  assert.equal(data.name, "hsbus-api");
  assert.equal(data.version, "0.1.0");
  // 9 家：CompanyId 01–09；7 家 live（含 07 祁门）按 COMPANY_ORDER 在前，3 家 unavailable 在后
  assert.equal(data.companies.length, COMPANIES.length);
  assert.equal(data.companies.length, 9);
  assert.deepEqual(
    data.companies.map((company) => company.id),
    ["01", "02", "04", "05", "07", "08", "09", "03", "06"],
  );
  const unavailable = data.companies.filter((company) => company.status === "unavailable");
  assert.equal(unavailable.length, 2);
  assert.equal(data.probe, undefined);
  assertMetaShape(body.meta);
});

test("GET /api/health?deep=1：并发探测 7 家 live，单家失败标记 ok:false 且带 error", async () => {
  const adapters = allLiveFakeAdapters({
    "02": {
      listLines: async () => {
        throw upstreamError("02", "http", 503);
      },
    },
  });
  const app = makeApp({ adapters });
  const { response, body } = await call<HealthDataWithProbe>(app, "/api/health?deep=1");

  assert.equal(response.status, 200);
  const data = okData(body);
  assert.ok(data.probe, "deep=1 应返回 probe");
  assert.equal(data.probe?.length, 7);
  const byCompany = new Map((data.probe ?? []).map((probe) => [probe.company, probe]));

  assert.equal(byCompany.get("01")?.ok, true);
  assert.equal(byCompany.get("07")?.ok, true, "07 祁门已复活，应参与探测且成功");
  assert.equal(typeof byCompany.get("01")?.latencyMs, "number");
  assert.ok((byCompany.get("01")?.latencyMs ?? -1) >= 0);

  const failed = byCompany.get("02");
  assert.equal(failed?.ok, false);
  assert.equal(failed?.error?.code, "UPSTREAM");
  assert.equal(failed?.error?.upstreamStatus, 503);
  assert.equal(failed?.error?.company, "02");
  assert.equal(data.probe?.filter((probe) => probe.ok).length, 6);
});

test("GET /api/health?deep=1：单家探测超时映射 TIMEOUT（不拖垮整体）", async () => {
  const adapters = allLiveFakeAdapters({
    "01": {
      // 永远不返回：依赖 probeTimeoutMs 的 deadline 兜底
      listLines: () => new Promise<never>(() => undefined),
    },
  });
  const app = makeApp({ adapters, probeTimeoutMs: 20 });
  const { response, body } = await call<HealthDataWithProbe>(app, "/api/health?deep=1");

  assert.equal(response.status, 200);
  const data = okData(body);
  const probe01 = data.probe?.find((probe) => probe.company === "01");
  assert.equal(probe01?.ok, false);
  assert.equal(probe01?.error?.code, "TIMEOUT");
  assert.equal(data.probe?.filter((probe) => probe.ok).length, 6);
});

test("GET /api/health：单家探测的普通异常兜底为 INTERNAL（不影响其他源）", async () => {
  const adapters = allLiveFakeAdapters({
    "04": {
      listLines: async () => {
        throw new Error("boom-internal");
      },
    },
  });
  const app = makeApp({ adapters });
  const { body } = await call<HealthDataWithProbe>(app, "/api/health?deep=1");
  const data = okData(body);
  const probe04 = data.probe?.find((probe) => probe.company === "04");
  assert.equal(probe04?.ok, false);
  const error: ApiError | undefined = probe04?.error;
  assert.equal(error?.code, "INTERNAL");
  // 内部错误信息不应原样透出
  assert.equal(JSON.stringify(body).includes("boom-internal"), false);
});
