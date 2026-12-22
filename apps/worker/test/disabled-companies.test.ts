import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/app.ts";
import {
  allLiveFakeAdapters,
  call,
  errorOf,
  makeApp,
  okData,
} from "./helpers/fakes.ts";

/**
 * DISABLED_COMPANIES：Cloudflare Workers 只支持标准端口，04/07/08 在 Workers 上必然不可用。
 * 部署时用环境变量关掉它们 —— 前端要看到「不可用 + 原因」，而不是一堆上游错误。
 */

test("DISABLED_COMPANIES：/api/companies 把被禁用源显示为 unavailable + 原因", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters(), env: { DISABLED_COMPANIES: "04,07,08" } });
  const data = okData<any>((await call(app, "/api/companies")).body);

  for (const id of ["04", "07", "08"]) {
    const meta = data.companies.find((company: any) => company.id === id);
    assert.ok(meta, `缺少公司 ${id}`);
    assert.equal(meta.status, "unavailable", `${id} 应被标记为不可用`);
    assert.match(meta.reason ?? "", /非标准端口/);
    assert.equal(meta.baseUrl, undefined);
    assert.equal(meta.supports.vehicles, false);
  }

  const enabled = data.companies.find((company: any) => company.id === "01");
  assert.equal(enabled.status, "live");
  assert.equal(data.companies.length, 9, "公司总数不变，只是状态变了");
});

test("DISABLED_COMPANIES：/api/lines?company=all 只聚合启用的源（不含被禁用项）", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters(), env: { DISABLED_COMPANIES: "04,07,08" } });
  const data = okData<any>((await call(app, "/api/lines?company=all")).body);
  assert.deepEqual(
    data.items.map((item: any) => item.company),
    ["01", "02", "05", "09"],
  );
  assert.equal(data.items.every((item: any) => item.lines.length > 0), true);
});

test("DISABLED_COMPANIES：/api/health?deep=1 只探测启用的 live 源", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters(), env: { DISABLED_COMPANIES: "04,07,08" } });
  const data = okData<any>((await call(app, "/api/health?deep=1")).body);
  assert.equal(data.probe.length, 4);
  assert.deepEqual(
    data.probe.map((probe: any) => probe.company).sort(),
    ["01", "02", "05", "09"],
  );
  assert.equal(
    data.probe.every((probe: any) => probe.ok),
    true,
  );
});

test("DISABLED_COMPANIES：单家显式请求被禁用源 → UNSUPPORTED 并带说明（不白打上游）", async () => {
  // 不注入 registry：默认 registry 会剔除被禁用的源
  const app = createApp({ env: { DISABLED_COMPANIES: "04" } });
  const { response, body } = await call(app, "/api/realtime?company=04&lineId=6001&direction=0");
  // 单家 handler 走 requireAdapter → 501 UNSUPPORTED（聚合接口是 404，两种都可接受）
  assert.ok(response.status === 501 || response.status === 404, `实际状态 ${response.status}`);
  assert.equal(errorOf(body).code, "UNSUPPORTED");
  assert.match(errorOf(body).message, /已禁用|非标准端口/);
});

test("DISABLED_COMPANIES 为空或含非法值时行为保持不变", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters(), env: {} });
  const live = okData<any>((await call(app, "/api/companies")).body).companies.filter(
    (company: any) => company.status === "live",
  );
  assert.equal(live.length, 7);

  const app2 = makeApp({ adapters: allLiveFakeAdapters(), env: { DISABLED_COMPANIES: "xx,99" } });
  const live2 = okData<any>((await call(app2, "/api/companies")).body).companies.filter(
    (company: any) => company.status === "live",
  );
  assert.equal(live2.length, 7, "非法 id 应被忽略");
});
