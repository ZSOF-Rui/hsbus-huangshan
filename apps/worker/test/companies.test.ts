import test from "node:test";
import assert from "node:assert/strict";
import { COMPANIES } from "@hsbus/core";
import type { CompaniesData } from "@hsbus/core";
import { assertMetaShape, call, makeApp, okData } from "./helpers/fakes.ts";

test("GET /api/companies：9 家全量（含 2 家 unavailable reason）、顺序固定", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<CompaniesData>(app, "/api/companies");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");

  const data = okData(body);
  // 9 家：7 家 live 按 COMPANY_ORDER 在前（07 祁门 2026-10-21 域名复活），
  // 2 家 unavailable（03/06 天迈内网）在后。
  assert.equal(data.companies.length, COMPANIES.length);
  assert.equal(data.companies.length, 9);
  assert.deepEqual(
    data.companies.map((company) => company.id),
    ["01", "02", "04", "05", "07", "08", "09", "03", "06"],
  );
  assert.equal(
    data.companies.filter((company) => company.status === "unavailable").length,
    2,
  );

  for (const company of data.companies) {
    assert.equal(typeof company.short, "string");
    assert.ok(company.short.length > 0);
    assert.equal(typeof company.family, "string");
    assert.equal(typeof company.supports, "object");
    if (company.status === "unavailable") {
      assert.ok(company.reason && company.reason.length > 0, `${company.id} 缺少不可用原因`);
      assert.equal(company.baseUrl, undefined);
    } else {
      assert.ok(company.baseUrl?.startsWith("http"), `${company.id} 缺少 baseUrl`);
    }
  }

  // 07 祁门：国朗触摸屏家族，域名复活后是 live（有 baseUrl、无 reason、车辆/线路可用、无到站预测）
  const qimen = data.companies.find((company) => company.id === "07");
  assert.ok(qimen, "缺少 07 祁门");
  assert.equal(qimen.status, "live");
  assert.equal(qimen.family, "guolang");
  assert.equal(qimen.reason, undefined);
  assert.ok(qimen.baseUrl?.startsWith("http://wx.qmxgj.com:280/Interact/"), `07 baseUrl 异常：${qimen.baseUrl}`);
  assert.equal(qimen.supports.vehicles, true);
  assert.equal(qimen.supports.arrivals, false);

  // 仍不可用的两家：原因必须能展示给用户
  assert.match(data.companies.find((company) => company.id === "03")?.reason ?? "", /内网|302/);
  assert.match(data.companies.find((company) => company.id === "06")?.reason ?? "", /内网|302/);
  // 09 黄山区已逆向接入：diiing 家族、live、有 baseUrl
  const huangshan = data.companies.find((company) => company.id === "09");
  assert.ok(huangshan);
  assert.equal(huangshan.status, "live");
  assert.equal(huangshan.family, "diiing");
  assert.ok(huangshan.baseUrl?.startsWith("https://hs.diiing.cn:9443/api"));
  assert.equal(huangshan.supports.vehicles, true);
  assert.equal(huangshan.supports.stationSearch, true);
  assertMetaShape(body.meta);
  assert.equal(body.meta.cached, undefined);
});
