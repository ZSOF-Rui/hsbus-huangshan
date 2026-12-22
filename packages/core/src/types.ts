/** 统一数据模型：所有适配器归一化到这些结构，前端与网关只认它 */

export type CompanyId = "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09";

export type PlatformFamily =
  | "uni-app" // 01 黄山市公交（api-gateway SaaS）
  | "dadao" // 02 徽安行（大道掌上公交）
  | "hengyu" // 04 歙县杭徽 / 08 黄山城际（恒宇电子 LineServer）
  | "xiuning-mvc" // 05 休宁（ASP.NET MVC 服务端渲染）
  | "tiamaes-waitbus" // 03 歙县城市 / 06 黟县（天迈，公网不可用）
  | "guolang" // 07 祁门（国朗/畅行触摸屏）
  | "diiing" // 09 黄山区（diiing 小程序 SaaS，站点级实时）
  | "unknown"; // 备用

export type SourceStatus = "live" | "unavailable";

/**
 * 方向约定（全项目统一）：
 * - 0 = 上行（Up，站点序号从小到大）
 * - 1 = 下行（Down）
 * 各源站自己的叫法在适配器里映射，例如 01 的 GetLineVehicle 用 direction=0|1，
 * 恒宇的 direct=0|1、sxx=1|2（sxx=1 上行），休宁的 IsUp=True|False。
 */
export type Direction = 0 | 1;

export interface GeoPoint {
  /** GCJ-02 经度（高德坐标系） */
  lng: number;
  /** GCJ-02 纬度 */
  lat: number;
}

export interface SourceCapabilities {
  lines: boolean;
  lineDetail: boolean;
  /** 线路实时车辆位置 */
  vehicles: boolean;
  /** 站点级到站预测 */
  arrivals: boolean;
  /** 站点名模糊搜索 */
  stationSearch: boolean;
}

export interface CompanyMeta {
  id: CompanyId;
  /** 公司全称 */
  name: string;
  /** 前端 Tab / 徽标用的短名 */
  short: string;
  family: PlatformFamily;
  status: SourceStatus;
  /** status=unavailable 时的判定依据（对照 HANDOFF v2） */
  reason?: string;
  /** 源站入口（文档用，后端不依赖） */
  entry: string;
  /** 适配器访问根地址 */
  baseUrl?: string;
  supports: SourceCapabilities;
  /** 该源的地理/服务范围说明 */
  coverage?: string;
  notes?: string[];
}

export interface LineSummary {
  /** 全局唯一：`${company}:${nativeId}:${direction}` */
  id: string;
  company: CompanyId;
  /** 源站自己的线路标识（01=GUID、02=数字 id、04/08=lineCode、05=线路编号） */
  nativeId: string;
  /** 源站业务编码，02 的 lineCode=8001 这类；04/08 与 nativeId 相同 */
  code?: string;
  name: string;
  /** 别名，例如「游1路」 */
  alias?: string;
  direction: Direction;
  startStation?: string;
  endStation?: string;
  /** 首班（原样保留源站格式，如 "06:40" / "6:00"） */
  firstTime?: string;
  lastTime?: string;
  price?: string;
  /** 该线路是否提供实时车辆数据 */
  realtime: boolean;
  updatedAt?: string;
  extra?: Record<string, unknown>;
}

export interface StationInfo {
  /** 全局唯一：`${company}:${nativeId}`；源站无稳定 id 时用 name 派生 */
  id: string;
  nativeId: string;
  name: string;
  point: GeoPoint;
  /** 站序，从 1 开始 */
  seq: number;
  /** 源站无经纬度时用 point={lng:0,lat:0} + extra.noCoord=true 标注（前端跳过地图打点） */
  extra?: Record<string, unknown>;
}

export interface LineDetail extends LineSummary {
  stations: StationInfo[];
  /** 线路轨迹（有则给，01 的 isStation=0 轨迹点 / 04 的 polyline 折线） */
  polyline: GeoPoint[];
  /** 数据抓取时间（ISO 8601） */
  fetchedAt: string;
}

export interface Vehicle {
  /** 源站车辆标识（车号/车牌/内部 id） */
  id: string;
  company: CompanyId;
  lineId?: string;
  lineName?: string;
  plate?: string;
  /** GCJ-02 坐标 */
  point: GeoPoint;
  direction: Direction;
  /** 当前所在站序（若能判断） */
  stopIndex?: number;
  /** 当前所在站点 id（源站给了就填；用于和 StationInfo.nativeId 对齐） */
  currentStationId?: string;
  /** 当前所在站点名（01/07 这类源站会直接告诉当前站；UI 显示在车牌下方） */
  currentStationName?: string;
  /** 上一站站名（01 有；用于「刚驶离 XX」提示） */
  previousStationName?: string;
  /** km/h */
  speed?: number;
  /** 源站数据时间（若有） */
  recordedAt?: string;
  /** 归一化时间 */
  capturedAt: string;
  extra?: Record<string, unknown>;
}

export interface Arrival {
  company: CompanyId;
  lineId?: string;
  lineName?: string;
  stationId?: string;
  stationName?: string;
  direction?: Direction;
  vehicleId?: string;
  plate?: string;
  /** 到站预计秒数 */
  etaSeconds?: number;
  /** 源站给的原文，如「3 分钟后到站」「即将到站」 */
  etaText?: string;
  /** 距离站点米数 */
  distanceM?: number;
  stopIndex?: number;
  capturedAt: string;
}

export interface StationArrivalResult {
  station: StationInfo;
  vehicles: Vehicle[];
  arrivals: Arrival[];
  fetchedAt: string;
}
