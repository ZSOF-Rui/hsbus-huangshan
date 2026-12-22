import { test } from "node:test";
import assert from "node:assert/strict";

import {
  allLiveFakeAdapters,
  call,
  createFakeAdapter,
  errorOf,
  makeApp,
  makeLineDetail,
  makeStation,
  okData,
} from "./helpers/fakes.ts";

function makeLiveApp() {
  const adapters = allLiveFakeAdapters();
  const app = makeApp({ adapters });
  const byCompany = new Map(adapters.map((adapter) => [adapter.company, adapter]));
  return { app, byCompany };
}

test("GET /api/live?company=01：按线扫描并去重，返回 linesScanned/linesTotal", async () => {
  const { app, byCompany } = makeLiveApp();
  const data = okData<any>((await call(app, "/api/live?company=01")).body);

  assert.equal(data.items.length, 1);
  const item = data.items[0];
  assert.equal(item.company, "01");
  assert.equal(item.linesScanned, 2, "假数据只有 2 条物理线路");
  assert.equal(item.linesTotal, 2);
  assert.equal(item.partial, false);
  assert.ok(item.vehicles.length >= 1, "应该有车辆");
  assert.equal(data.totalVehicles, item.vehicles.length);
  assert.ok(typeof data.updatedAt === "string");

  // 每条路线两个方向都会被扫到（2 条物理线路、3 个方向）
  assert.equal(byCompany.get("01")!.calls.getVehicles, 3);
});

test("GET /api/live?company=01：20s 缓存，第二次不再回源；refresh=1 强制刷新", async () => {
  const { app, byCompany } = makeLiveApp();
  await call(app, "/api/live?company=01");
  const afterFirst = byCompany.get("01")!.calls.getVehicles;
  assert.equal(afterFirst, 3);

  await call(app, "/api/live?company=01");
  assert.equal(byCompany.get("01")!.calls.getVehicles, afterFirst, "第二次应命中缓存");

  await call(app, "/api/live?company=01&refresh=1");
  assert.equal(byCompany.get("01")!.calls.getVehicles, afterFirst + 3, "refresh=1 应重新扫描");
});

test("GET /api/live?company=05：从站点 extra 合成站级车辆（车号 + 当前站 + 站序）", async () => {
  const stationWithBus = makeStation("05", {
    nativeId: "1#0#2",
    name: "岩前村",
    seq: 2,
    point: { lng: 118.21, lat: 29.79 },
    extra: { vehicleCount: 1, plate: "D09890D" },
  });
  const adapter = createFakeAdapter({
    company: "05",
    lineDetail: makeLineDetail("05", {
      name: "1路",
      nativeId: "1",
      direction: 0,
      stations: [makeStation("05", { nativeId: "1#0#1", name: "齐云山", seq: 1 }), stationWithBus],
    }),
  });
  const app = makeApp({ adapters: [adapter] });

  const data = okData<any>((await call(app, "/api/live?company=05")).body);
  const item = data.items[0];
  assert.equal(item.company, "05");
  assert.equal(item.unsupportedReason, undefined, "05 现在应该能上首页看板");
  assert.equal(item.vehicles.length, 1);
  const vehicle = item.vehicles[0];
  assert.equal(vehicle.plate, "D09890D");
  assert.equal(vehicle.currentStationName, "岩前村");
  assert.equal(vehicle.stopIndex, 2);
  assert.equal(data.totalVehicles, 1);
});

test("GET /api/live?company=07：祁门也按线路扫描实时车辆（不再硬编码无车）", async () => {
  const { app, byCompany } = makeLiveApp();
  const data = okData<any>((await call(app, "/api/live?company=07")).body);
  const item = data.items[0];
  assert.equal(item.company, "07");
  assert.equal(item.unsupportedReason, undefined, "07 现在应该能扫线路");
  assert.ok(item.vehicles.length >= 1, "假适配器每条线都会返回车辆");
  assert.ok(byCompany.get("07")!.calls.getVehicles > 0, "应该调用过 getVehicles");
});

test("GET /api/live?company=all：7 家 live 都有 item，05/07 带说明", async () => {
  const { app } = makeLiveApp();
  const data = okData<any>((await call(app, "/api/live?company=all")).body);
  assert.equal(data.items.length, 7);
  assert.deepEqual(
    data.items.map((item: any) => item.company),
    ["01", "02", "04", "05", "07", "08", "09"],
  );
  assert.ok(data.totalVehicles > 0);
});

test("GET /api/live：未知公司 404 UNSUPPORTED", async () => {
  const { app } = makeLiveApp();
  const { response, body } = await call(app, "/api/live?company=99");
  assert.equal(response.status, 404);
  assert.equal(errorOf(body).code, "UNSUPPORTED");
});

test("GET /api/live：单家源失败只进 item.error，不影响其它家", async () => {
  const adapters = allLiveFakeAdapters({
    "02": {
      listLines: async () => {
        throw new Error("boom");
      },
    },
  });
  const app = makeApp({ adapters });
  const data = okData<any>((await call(app, "/api/live?company=all")).body);
  const item02 = data.items.find((item: any) => item.company === "02");
  assert.ok(item02.error, "02 应该有 error");
  const item01 = data.items.find((item: any) => item.company === "01");
  assert.equal(item01.error, undefined);
  assert.ok(item01.vehicles.length > 0);
});
