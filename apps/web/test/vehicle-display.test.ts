/**
 * 展示层契约测试（node --test）：方向口径、lineId 解析、车牌口径、车辆站点修正。
 * 覆盖用户实测的两类问题：①地图图标与文字上下行相反；②同一辆车在卡片和地图气泡里位置/方向不一致。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { StationVehicleMark } from "../src/lib/station-extra.ts";
import type { Direction, GeoPoint, StationInfo, Vehicle } from "@hsbus/core/types";
import { directionArrow, directionClass, directionLabel } from "../src/lib/format.ts";
import { stationVehicleSummary } from "../src/lib/station-extra.ts";
import {
  normalizeVehiclesToStations,
  parseVehicleLineRef,
  plateLabel,
  vehicleCardInfo,
  vehicleInfoHtml,
  vehiclePlateLabel,
} from "../src/lib/vehicle.ts";

function station(seq: number, name: string, lng: number, lat: number): StationInfo {
  return { id: `01:${name}`, nativeId: `st-${seq}`, name, seq, point: { lng, lat } };
}

function vehicle(over: Partial<Vehicle> & { id: string }): Vehicle {
  return { company: "01", point: { lng: 118.3, lat: 29.7 }, direction: 0, capturedAt: "2026-10-22T16:00:00.000Z", ...over };
}

test("方向口径：文案、箭头、配色三者必须同时成立（0=上行/▲/绿，1=下行/▼/橙）", () => {
  assert.equal(directionLabel(0), "上行");
  assert.equal(directionArrow(0), "▲");
  assert.equal(directionClass(0), "is-up");
  assert.equal(directionLabel(1), "下行");
  assert.equal(directionArrow(1), "▼");
  assert.equal(directionClass(1), "is-down");
  // 方向未知：文字说明未知，图标不能画成下行
  assert.equal(directionLabel(undefined), "方向未知");
  assert.equal(directionClass(undefined), "is-up");
});

test("车辆卡片的方向就是原值，展示文案/箭头由 format 层给（不再各自硬编码三元）", () => {
  const down = vehicle({ id: "v1", direction: 1 as Direction });
  const info = vehicleCardInfo(down);
  assert.equal(info.direction, 1);
  assert.equal(directionArrow(info.direction), directionArrow(down.direction));
  assert.equal(directionClass(info.direction), directionClass(down.direction));
});

test("parseVehicleLineRef：company:nativeId:direction；线路名含冒号也能还原", () => {
  assert.deepEqual(parseVehicleLineRef(vehicle({ id: "v", lineId: "01:GUID-ABC:0" })), { nativeId: "GUID-ABC", direction: 0 });
  assert.deepEqual(parseVehicleLineRef(vehicle({ id: "v", lineId: "05:1路:区间:1" })), { nativeId: "1路:区间", direction: 1 });
  // 不是线路引用的形态（站点 id / 缺方向段）→ null，调用方不跳转
  assert.equal(parseVehicleLineRef(vehicle({ id: "v", lineId: "01:station-only" })), null);
  assert.equal(parseVehicleLineRef(vehicle({ id: "v", lineId: "01:abc:2" })), null);
  assert.equal(parseVehicleLineRef(vehicle({ id: "v" })), null);
});

test("车牌口径：真车牌原样、自编号加「车号」、无车牌用车辆 id", () => {
  assert.equal(vehiclePlateLabel(vehicle({ id: "v", plate: "皖J90021" })), "皖J90021");
  assert.equal(vehiclePlateLabel(vehicle({ id: "v", plate: "hz008" })), "车号 hz008");
  assert.equal(vehiclePlateLabel(vehicle({ id: "v", plate: "  " })), "车号 v");
});

test("同一编号在车辆、到站预测、站点标注里必须是同一串文案", () => {
  assert.equal(plateLabel("hz008"), vehiclePlateLabel(vehicle({ id: "v", plate: "hz008" })));
  assert.equal(plateLabel(undefined, "hz008"), "车号 hz008");
  assert.equal(plateLabel("皖J90021", "hz008"), "皖J90021");
  assert.equal(plateLabel(undefined), "");
  const mark: StationVehicleMark = { count: 1, plate: "D09869D" };
  assert.equal(stationVehicleSummary(mark), "1 辆车 · 车号 D09869D");
  assert.equal(stationVehicleSummary({ count: 0, cell2Text: "暂无" }), "暂无");
});

test("站点修正：上报站离坐标很远时改成最近站，站名/站序/站点 id 一起改", () => {
  const stations = [station(1, "起点", 118.3, 29.7), station(2, "中间站", 118.31, 29.705), station(3, "终点", 118.32, 29.71)];
  // 车实际停在「中间站」旁边，源站却报「终点」
  const bad = vehicle({
    id: "v1",
    plate: "皖J90021",
    point: { lng: 118.3102, lat: 29.7052 } as GeoPoint,
    currentStationId: "st-3",
    currentStationName: "终点",
    stopIndex: 3,
  });
  const [fixed] = normalizeVehiclesToStations([bad], stations);
  assert.ok(fixed);
  assert.equal(fixed.currentStationName, "中间站");
  assert.equal(fixed.stopIndex, 2);
  assert.equal(fixed.currentStationId, "st-2");
  assert.equal(fixed.extra?.sourceStationName, "终点");

  // 卡片、地图气泡、站点列表读到的必须是同一站
  const card = vehicleCardInfo(fixed);
  assert.ok(card.location.includes("当前位置：中间站"));
  const atHere = stations.filter((s) => fixed.currentStationId === s.nativeId || fixed.stopIndex === s.seq);
  assert.equal(atHere.length, 1);
  assert.equal(atHere[0]?.name, "中间站");
});

test("站点修正的边界：坐标远离所有站点、上报站本身就对、无坐标车辆都不改", () => {
  const stations = [station(1, "起点", 118.3, 29.7), station(2, "中间站", 118.31, 29.705)];
  const far = vehicle({ id: "v2", point: { lng: 118.5, lat: 29.9 }, currentStationName: "起点", stopIndex: 1 });
  assert.equal(normalizeVehiclesToStations([far], stations)[0], far);

  const correct = vehicle({ id: "v3", point: { lng: 118.3101, lat: 29.7051 }, currentStationName: "中间站", stopIndex: 2 });
  const kept = normalizeVehiclesToStations([correct], stations)[0];
  assert.equal(kept?.currentStationName, "中间站");
  assert.equal(kept?.stopIndex, 2);

  const noCoords = vehicle({ id: "v4", point: { lng: 0, lat: 0 }, currentStationName: "起点", stopIndex: 1 });
  assert.equal(normalizeVehiclesToStations([noCoords], stations)[0], noCoords);
});

test("源站报的站名不在本站线路上（如整条线报终点）也按最近站修正", () => {
  const stations = [station(1, "起点", 118.3, 29.7), station(2, "中间站", 118.31, 29.705)];
  const alien = vehicle({ id: "v5", point: { lng: 118.3101, lat: 29.7051 }, currentStationName: "不存在的路名" });
  const [fixed] = normalizeVehiclesToStations([alien], stations);
  assert.equal(fixed?.currentStationName, "中间站");
  assert.equal(fixed?.currentStationId, "st-2");
});

/**
 * 用户实测（2026-10-23 08:07，21 路下行 皖J90041）：
 * 源站成对给出 当前=区示范幼儿园 / 上一站=东城实验小学（表里正好是前一站），
 * 但旧实现按「几何最近站」（东城实验小学）另推了一个上一站，卡片变成
 * 「当前位置：区示范幼儿园 · 上一站：桑园小区西门」——自己跟自己矛盾，地图气泡又自成第三套。
 * 现在只有一处渲染（lib/vehicle.ts），且只有真的改写了当前位置时才重推上一站。
 */
test("源站自洽时原样保留：卡片与气泡都不得改写上一站", () => {
  const stations = [
    station(3, "桑园小区西门", 118.3, 29.7),
    station(4, "东城实验小学", 118.302, 29.701),
    station(5, "区示范幼儿园", 118.304, 29.702),
  ];
  // 车在东城实验小学附近，源站说它已经到区示范幼儿园（两站相距约 200m，未触发改写阈值）
  const raw = vehicle({
    id: "41",
    plate: "皖J90041",
    direction: 1 as Direction,
    point: { lng: 118.3021, lat: 29.7011 } as GeoPoint,
    currentStationName: "区示范幼儿园",
    previousStationName: "东城实验小学",
  });
  const [kept] = normalizeVehiclesToStations([raw], stations);
  assert.ok(kept);
  assert.equal(kept.currentStationName, "区示范幼儿园");
  assert.equal(kept.previousStationName, "东城实验小学");
  assert.ok(!kept.extra?.sourceStationName, "没改写就不该留改写痕迹");

  const card = vehicleCardInfo(kept);
  const html = vehicleInfoHtml(kept, "21路");
  assert.equal(card.location, "当前位置：区示范幼儿园 · 上一站：东城实验小学");
  assert.ok(html.includes("当前位置：区示范幼儿园"), "气泡当前位置要和卡片一致");
  assert.ok(html.includes("上一站：东城实验小学"), "气泡上一站要和卡片一致");
  assert.ok(!html.includes("桑园小区西门"), "不得再按几何最近站另推一个上一站");
  assert.ok(html.includes("方向：下行"), "方向文案与卡片同源");
  assert.ok(html.includes("皖J90041"), "车牌口径与卡片一致");
});

test("改写当前位置时，上一站必须是新当前位置的前一站", () => {
  const stations = [
    station(3, "桑园小区西门", 118.3, 29.7),
    station(4, "东城实验小学", 118.32, 29.71),
    station(5, "区示范幼儿园", 118.34, 29.72),
  ];
  const liar = vehicle({
    id: "42",
    plate: "皖J90051",
    point: { lng: 118.3201, lat: 29.7101 } as GeoPoint,
    currentStationName: "区示范幼儿园",
    previousStationName: "随便写的站",
    stopIndex: 9,
  });
  const [fixed] = normalizeVehiclesToStations([liar], stations);
  assert.ok(fixed);
  assert.equal(fixed.currentStationName, "东城实验小学");
  assert.equal(fixed.previousStationName, "桑园小区西门");
  assert.equal(fixed.stopIndex, 4);

  const card = vehicleCardInfo(fixed);
  const html = vehicleInfoHtml(fixed, "21路");
  assert.equal(card.location, "当前位置：东城实验小学 · 上一站：桑园小区西门");
  assert.ok(html.includes("当前位置：东城实验小学") && html.includes("上一站：桑园小区西门"));
  assert.ok(!html.includes("随便写的站") && !html.includes("区示范幼儿园"), "气泡不得回显被修正掉的源站原文");
});
