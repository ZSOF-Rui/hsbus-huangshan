import test from "node:test";
import assert from "node:assert/strict";
import type { SearchData } from "@hsbus/core";
import {
  allLiveFakeAdapters,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  makeLine,
  makeStation,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/search：站点名 + 线路名双侧匹配（单家）", async () => {
  const fake = createFakeAdapter({
    company: "01",
    stations: [
      makeStation("01", { nativeId: "S1", name: "火车站" }),
      makeStation("01", { nativeId: "S2", name: "火车站北" }),
    ],
    lines: [
      makeLine("01", { nativeId: "1001", name: "1路" }),
      makeLine("01", { nativeId: "1002", name: "游1路", alias: "Y1" }),
      makeLine("01", { nativeId: "1003", name: "2路" }),
    ],
  });
  const app = makeApp({ adapters: [fake] });

  const byStation = await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("火车站")}`);
  assert.equal(byStation.response.status, 200);
  assert.equal(byStation.response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
  const stationData = okData(byStation.body);
  assert.equal(stationData.query, "火车站");
  assert.equal(stationData.items.length, 1);
  assert.equal(stationData.items[0]!.stations.length, 2);
  assert.equal(stationData.items[0]!.lines.length, 0);

  const byLine = await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("1路")}`);
  const lineData = okData(byLine.body);
  assert.equal(lineData.items[0]!.lines.length, 2);
  assert.deepEqual(
    lineData.items[0]!.lines.map((line) => line.name),
    ["1路", "游1路"],
  );
  assert.equal(fake.calls.searchStations, 2);
});

test("GET /api/search：每类结果最多 20 条", async () => {
  const stations = Array.from({ length: 25 }, (_, index) =>
    makeStation("01", { nativeId: `S${index}`, name: `火车站${index}`, seq: index + 1 }),
  );
  const lines = Array.from({ length: 25 }, (_, index) =>
    makeLine("01", { nativeId: `L${index}`, name: `火车站线路${index}` }),
  );
  const fake = createFakeAdapter({ company: "01", stations, lines });
  const app = makeApp({ adapters: [fake] });
  const { body } = await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("火车站")}`);
  const data = okData(body);
  assert.equal(data.items[0]!.stations.length, 20);
  assert.equal(data.items[0]!.lines.length, 20);
});

test("GET /api/search?company=all：单家失败进 meta.partial，其余正常", async () => {
  const adapters = allLiveFakeAdapters({
    "04": {
      listLines: async () => {
        throw upstreamError("04", "http", 500);
      },
    },
  });
  const app = makeApp({ adapters });
  const { response, body } = await call<SearchData>(app, `/api/search?company=all&q=${encodeURIComponent("火车站")}`);

  assert.equal(response.status, 200);
  const data = okData(body);
  assert.equal(data.items.length, 7);
  assert.ok(body.meta.partial);
  assert.equal(body.meta.partial?.length, 1);
  assert.equal(body.meta.partial?.[0]!.company, "04");

  const failed = data.items.find((item) => item.company === "04");
  assert.ok(failed);
  assert.deepEqual(failed.stations, []);
  assert.deepEqual(failed.lines, []);
  assert.equal(failed.error?.code, "UPSTREAM");
});

test("GET /api/search：公司不支持站点搜索时只回线路匹配（不是错误）", async () => {
  const fake = createFakeAdapter({
    company: "01",
    meta: { supports: { stationSearch: false } },
    lines: [makeLine("01", { nativeId: "1001", name: "火车站专线" })],
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("火车站")}`);
  assert.equal(response.status, 200);
  const data = okData(body);
  assert.deepEqual(data.items[0]!.stations, []);
  assert.equal(data.items[0]!.lines.length, 1);
  assert.equal(data.items[0]!.error, undefined);
});

test("GET /api/search：q 缺失或空白 → 400 BAD_REQUEST", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters() });

  const missing = await call<SearchData>(app, "/api/search");
  assert.equal(missing.response.status, 400);
  assert.equal(errorOf(missing.body).code, "BAD_REQUEST");

  const blank = await call<SearchData>(app, "/api/search?q=%20%20");
  assert.equal(blank.response.status, 400);
  assert.equal(errorOf(blank.body).code, "BAD_REQUEST");
});

test("GET /api/search：缓存命中后不再回源（search key 含 company+q）", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });

  await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("火车站")}`);
  const searchCallsAfterFirst = fake.calls.searchStations;
  const second = await call<SearchData>(app, `/api/search?company=01&q=${encodeURIComponent("火车站")}`);
  assert.equal(second.body.meta.cached, true);
  assert.equal(fake.calls.searchStations, searchCallsAfterFirst);
});

test("GET /api/search：04/08（stationSearch=false）跳过站点搜索，只回线路匹配且不报错", async () => {
  const fake = createFakeAdapter({
    company: "04",
    lines: [makeLine("04", { nativeId: "6001", name: "游1路", alias: "6001" })],
  });
  assert.equal(fake.meta.supports.stationSearch, false, "04 恒宇源站搜索不可用，能力应为 false");

  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<SearchData>(app, `/api/search?company=04&q=${encodeURIComponent("游1")}`);
  assert.equal(response.status, 200);
  assert.equal(fake.calls.searchStations, 0, "stationSearch=false 时不应调用 searchStations");
  const data = okData(body);
  assert.deepEqual(data.items[0]!.stations, []);
  assert.equal(data.items[0]!.lines.length, 1);
  assert.equal(data.items[0]!.error, undefined);
  assert.equal(body.meta.partial, undefined);
});

test("GET /api/search：未知/停运公司 404 UNSUPPORTED", async () => {
  const app = makeApp({ adapters: [] });
  const unknown = await call<SearchData>(app, "/api/search?company=99&q=x");
  assert.equal(unknown.response.status, 404);
  assert.equal(errorOf(unknown.body).code, "UNSUPPORTED");

  const unavailable = await call<SearchData>(app, "/api/search?company=06&q=x");
  assert.equal(unavailable.response.status, 404);
  assert.equal(errorOf(unavailable.body).code, "UNSUPPORTED");
});
