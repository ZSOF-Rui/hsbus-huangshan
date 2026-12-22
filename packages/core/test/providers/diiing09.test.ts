import assert from "node:assert/strict";
import { test } from "node:test";

import type { AdapterConfig } from "../../src/adapter.ts";
import { createDiiing09Adapter } from "../../src/providers/diiing09.ts";
import { createFixtureFetch, createTestContext } from "../helpers/fixtures.ts";
import type { FixtureRoute } from "../helpers/fixtures.ts";

const BASE = "https://hs.diiing.cn:9443/api";

function routes(): FixtureRoute[] {
  return [
    { name: "routes", match: /route\/combobox\/search/, reply: { file: "fixtures/09/10_routes.json" } },
    { name: "detail", match: /route\/detail/, reply: { file: "fixtures/09/20_detail_59.json" } },
    { name: "stops", match: /stop\/near/, reply: { body: '{"retcode":"0","data":[]}' } },
  ];
}

function create() {
  const fixtureFetch = createFixtureFetch(routes());
  const config: AdapterConfig = { company: "09", baseUrl: BASE, fetchImpl: fixtureFetch.fetch };
  return { adapter: createDiiing09Adapter(config), fixtureFetch };
}

test("09 listLines：34 条方向记录配对成 17 条物理线，start/end 来自 origin/terminal", async () => {
  const { adapter, fixtureFetch } = create();
  const ctx = createTestContext(fixtureFetch);
  const lines = await adapter.listLines(ctx);

  assert.equal(lines.length, 34);
  assert.equal(new Set(lines.map((line) => line.nativeId)).size, 17);
  const up = lines.find((line) => line.nativeId === "59" && line.direction === 0);
  assert.ok(up);
  assert.equal(up.name, "10路 洋田专线");
  assert.equal(up.startStation, "洋田");
  assert.equal(up.endStation, "市政转盘");
  assert.equal(up.firstTime, "08:10");
});

test("09 getLine：详情 stops 映射为站点；searchStations 用 stop/near 过滤", async () => {
  const { adapter, fixtureFetch } = create();
  const ctx = createTestContext(fixtureFetch);

  const detail = await adapter.getLine("59", 0, ctx);
  assert.ok(detail.stations.length > 0);
  assert.equal(detail.stations[0]?.name, "洋田");
  assert.equal(detail.startStation, "洋田");
  assert.equal(detail.endStation, "市政转盘");

  // stop/near 返回空数组时搜索为空，不报错
  const stations = await adapter.searchStations?.("洋田", ctx);
  assert.ok(stations);
  assert.deepEqual(stations, []);
});
