import test from "node:test";
import assert from "node:assert/strict";
import type { LinesData } from "@hsbus/core";
import {
  allLiveFakeAdapters,
  assertMetaShape,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  makeLine,
  okData,
  upstreamError,
} from "./helpers/fakes.ts";

test("GET /api/lines?company=01：单家成功 + 第二次命中缓存（不回源）", async () => {
  const fake = createFakeAdapter({
    company: "01",
    lines: [
      makeLine("01", { nativeId: "1001", name: "1路", direction: 0 }),
      makeLine("01", { nativeId: "1002", name: "2路", direction: 0 }),
    ],
  });
  const app = makeApp({ adapters: [fake] });

  const first = await call<LinesData>(app, "/api/lines?company=01");
  assert.equal(first.response.status, 200);
  assert.equal(first.response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
  const firstData = okData(first.body);
  assert.equal(firstData.items.length, 1);
  assert.equal(firstData.items[0]!.company, "01");
  assert.equal(firstData.items[0]!.short, "黄山公交");
  assert.equal(firstData.items[0]!.lines.length, 2);
  assert.equal(firstData.totalLines, 2);
  assert.equal(first.body.meta.cached, undefined, "首次请求不应标记 cached");
  assert.equal(fake.calls.listLines, 1);
  assertMetaShape(first.body.meta);

  const second = await call<LinesData>(app, "/api/lines?company=01");
  assert.equal(second.response.status, 200);
  assert.equal(second.body.meta.cached, true, "第二次请求应命中缓存");
  assert.equal(fake.calls.listLines, 1, "命中缓存时不得再回源");
  assert.deepEqual(okData(second.body), firstData);
});

test("GET /api/lines?company=all：并发 5 家；单家失败进 meta.partial 且响应仍 200", async () => {
  const adapters = allLiveFakeAdapters({
    "04": {
      listLines: async () => {
        throw upstreamError("04", "http", 500);
      },
    },
  });
  const app = makeApp({ adapters });
  const { response, body } = await call<LinesData>(app, "/api/lines?company=all");

  assert.equal(response.status, 200);
  const data = okData(body);
  assert.equal(data.items.length, 7);
  assert.deepEqual(
    data.items.map((item) => item.company),
    ["01", "02", "04", "05", "07", "08", "09"],
  );

  const failed = data.items.find((item) => item.company === "04");
  assert.ok(failed);
  assert.deepEqual(failed.lines, []);
  assert.equal(failed.error?.code, "UPSTREAM");
  assert.equal(failed.error?.company, "04");

  assert.ok(body.meta.partial, "应给出 meta.partial");
  assert.equal(body.meta.partial?.length, 1);
  assert.equal(body.meta.partial?.[0]!.company, "04");
  assert.equal(body.meta.partial?.[0]!.error.code, "UPSTREAM");
  assert.equal(body.meta.partial?.[0]!.error.upstreamStatus, 500);

  // 成功的 5 家正常返回线路，totalLines 只统计成功项
  const successItems = data.items.filter((item) => item.company !== "04");
  assert.ok(successItems.every((item) => item.lines.length === 3));
  assert.equal(data.totalLines, 18);
});

test("GET /api/lines：company 缺省等价于 all", async () => {
  const app = makeApp({ adapters: allLiveFakeAdapters() });
  const { response, body } = await call<LinesData>(app, "/api/lines");
  assert.equal(response.status, 200);
  assert.equal(okData(body).items.length, 7);
});

test("GET /api/lines?q=：按线路名/别名本地过滤（大小写/空格/全角归一）", async () => {
  const fake = createFakeAdapter({
    company: "01",
    lines: [
      makeLine("01", { nativeId: "1001", name: "1路" }),
      makeLine("01", { nativeId: "1002", name: "游1路", alias: "Y1" }),
      makeLine("01", { nativeId: "1003", name: "6001路" }),
    ],
  });
  const app = makeApp({ adapters: [fake] });

  const byAlias = await call<LinesData>(app, `/api/lines?company=01&q=${encodeURIComponent(" 游 1 路 ")}`);
  const aliasData = okData(byAlias.body);
  assert.equal(aliasData.totalLines, 1);
  assert.equal(aliasData.items[0]!.lines[0]!.name, "游1路");

  // 全角数字 + 小写归一
  const byFullWidth = await call<LinesData>(app, `/api/lines?company=01&q=${encodeURIComponent("６００１")}`);
  assert.equal(okData(byFullWidth.body).totalLines, 1);
  assert.equal(okData(byFullWidth.body).items[0]!.lines[0]!.name, "6001路");

  const noMatch = await call<LinesData>(app, `/api/lines?company=01&q=${encodeURIComponent("不存在的线路")}`);
  assert.equal(okData(noMatch.body).totalLines, 0);
});

test("GET /api/lines?company=03：停运公司 404 UNSUPPORTED 且提示原因", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<LinesData>(app, "/api/lines?company=03");
  assert.equal(response.status, 404);
  const error = errorOf(body);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.message, /不可用/);
  assert.match(error.message, /歙县城市/);
});

test("GET /api/lines?company=99：未知公司 404 UNSUPPORTED", async () => {
  const app = makeApp({ adapters: [] });
  const { response, body } = await call<LinesData>(app, "/api/lines?company=99");
  assert.equal(response.status, 404);
  const error = errorOf(body);
  assert.equal(error.code, "UNSUPPORTED");
  assert.match(error.message, /未知公司/);
});

test("GET /api/lines?company=01&refresh=1：跳过缓存强制回源", async () => {
  const fake = createFakeAdapter({ company: "01" });
  const app = makeApp({ adapters: [fake] });

  await call<LinesData>(app, "/api/lines?company=01");
  assert.equal(fake.calls.listLines, 1);

  const refreshed = await call<LinesData>(app, "/api/lines?company=01&refresh=1");
  assert.equal(refreshed.body.meta.cached, undefined);
  assert.equal(fake.calls.listLines, 2, "refresh=1 必须绕过缓存");

  // refresh=0 维持缓存命中
  await call<LinesData>(app, "/api/lines?company=01&refresh=0");
  assert.equal(fake.calls.listLines, 2);
});

test("GET /api/lines?company=01：单家上游失败直接 502 UPSTREAM", async () => {
  const fake = createFakeAdapter({
    company: "01",
    listLines: async () => {
      throw upstreamError("01", "network");
    },
  });
  const app = makeApp({ adapters: [fake] });
  const { response, body } = await call<LinesData>(app, "/api/lines?company=01");
  assert.equal(response.status, 502);
  const error = errorOf(body);
  assert.equal(error.code, "UPSTREAM");
  assert.equal(error.upstreamKind, "network");
  assert.equal(error.company, "01");
});

test("GET /api/lines?company=all：trace 中不出现上游 URL/token/body", async () => {
  const fake = createFakeAdapter({
    company: "01",
    listLines: async () => {
      throw upstreamError("01", "http", 500);
    },
  });
  const app = makeApp({ adapters: [fake, ...allLiveFakeAdapters().filter((item) => item.company !== "01")] });
  const { body } = await call<LinesData>(app, "/api/lines?company=all");
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes("upstream.invalid"), false);
  assert.equal(serialized.includes("secret-token"), false);
  assert.equal(serialized.includes("SECRET_BODY_SHOULD_NOT_LEAK"), false);
});
