import type { CompanyMeta } from "./types.ts";

/**
 * 9 家源站元数据（v2，对照 HANDOFF.md 第 11 节 / 探针 probe4 实测）。
 *
 * `baseUrl` 只给 live 的 7 家用；unavailable 的 2 家（03/06）保留 reason 以便前端展示「为什么没有」，
 * 这样用户不会以为是聚合站漏数据。
 */
export const COMPANIES: readonly CompanyMeta[] = [
  {
    id: "01",
    name: "黄山市公共交通有限公司",
    short: "黄山公交",
    family: "uni-app",
    status: "live",
    entry: "https://p8989.huangshangongjiaobj.com/web-ui/h5/#/pages/realtime/realtime",
    baseUrl: "https://p8989.huangshangongjiaobj.com/api-gateway/",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: true, stationSearch: true },
    coverage: "屯溪城区（源站 46 条线路，隐藏历史/重复线路后展示 32 条）",
    notes: [
      "登录：POST home/api/home/login_rs_wx，domainCode=hsgj 必填，token 放 Authorization: token <值>",
      "线路 id 是 32 位 GUID，不是线路号",
      "GetVehicleByStationId 可做站点→多线路→实时车辆的一站式查询",
    ],
  },
  {
    id: "02",
    name: "黄山市徽安行公交运营有限公司",
    short: "徽安行",
    family: "dadao",
    status: "live",
    entry: "http://app.ahxdbus.cn/qroute",
    baseUrl: "http://app.ahxdbus.cn/api",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: false, stationSearch: true },
    coverage: "徽州区（23 条线路，areaCode=341004）",
    notes: [
      "免登录：GET /bus/index/getToken → 响应头/字段里的 token 放请求头 token",
      "listCars 用 lineCode(8001 等业务码)，details 用 lineId+必带 direction，搞错直接 400",
      "站点同时给 GCJ-02 与 BD-09 两套坐标，取 longitude/latitude",
    ],
  },
  {
    id: "03",
    name: "歙县城市公共交通有限公司",
    short: "歙县城市",
    family: "tiamaes-waitbus",
    status: "unavailable",
    reason:
      "POST /waitbus/public/lines 被 302 到 http://192.168.236.77:20007/waitbus/login.html（内网 IP，公网不可达），usercenter 服务 503；平台级部署缺陷，匿名无法取 token",
    entry: "https://osoc.tiamaes.com/shexian/index.html#/home/allBusLine",
    supports: { lines: false, lineDetail: false, vehicles: false, arrivals: false, stationSearch: false },
    notes: ["静态壳 index.html 仍 200，接口全在内网。若平台改回公网，按《说明书》5.4 的 tiamaes 接口表接入"],
  },
  {
    id: "04",
    name: "歙县杭徽公共交通有限公司",
    short: "歙县杭徽",
    family: "hengyu",
    status: "live",
    entry: "http://114.98.232.234:8048/LineServer/weiXin/LinePageStyle.jsp",
    baseUrl: "http://114.98.232.234:8048/LineServer/",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: true, stationSearch: false },
    coverage: "歙县（33 条线路：901/6001/6002/902/903/6006/927/928…）",
    notes: [
      "全部接口裸调用无需登录（无 Cookie 也 200）",
      "goToLinePage 必须跟随 302 才到 LinePageStyle.jsp",
      "车辆坐标是 BD-09，入库前转 GCJ-02",
      "站点查询 BusOnLine!QueryStation.action 实测不可用：多种站名返回 500 空页或直接挂起（8s/15s 超时），故不支持站点搜索",
    ],
  },
  {
    id: "05",
    name: "休宁公共交通有限公司",
    short: "休宁",
    family: "xiuning-mvc",
    status: "live",
    entry: "http://wx.xiuningpublictransport.com/Line/LineList?DomainId=1",
    baseUrl: "http://wx.xiuningpublictransport.com",
    supports: { lines: true, lineDetail: true, vehicles: false, arrivals: true, stationSearch: true },
    coverage: "休宁县（1/2/3/106/201… 共 23 条线路）",
    notes: [
      "纯服务端渲染 HTML，整页 20s 自动刷新，页面只有站名；站点坐标由高德离线地理编码表（data/xiuning-station-coords）按站名补全",
      "实时到站写在各站行的 cell-2 / cell-4 单元格里，白天才有内容，需复验",
      "只有 HTML 可解析，务必限速（源站每次查询都要渲染整页）",
    ],
  },
  {
    id: "06",
    name: "黟县公交（全域旅游公交）",
    short: "黟县",
    family: "tiamaes-waitbus",
    status: "unavailable",
    reason:
      "同 03：/yixian/waitbus/public/lines → 302 http://192.168.235.99:20007/waitbus/login.html（内网 IP，公网不可达）",
    entry: "https://zhuanfa.tiamaes.com/yixian/index.html#/home/index",
    supports: { lines: false, lineDetail: false, vehicles: false, arrivals: false, stationSearch: false },
    notes: ["与 03 同一套 tiamaes 前端（接口映射表仅 usercenterLine 路径不同）"],
  },
  {
    id: "07",
    name: "祁门县公共交通有限公司",
    short: "祁门",
    family: "guolang",
    status: "live",
    entry: "http://wx.qmxgj.com:280/Interact/touchscreen/MenuLeft?parentId=2&code=000001&systemType=2&domainId=false",
    baseUrl: "http://wx.qmxgj.com:280/Interact/",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: false, stationSearch: true },
    coverage: "祁门县（44 条线路：1/2/3/6/101…708、西湖线、208A、604A）",
    notes: [
      "2026-10-21 复测：域名已恢复（公网 A 记录 114.104.161.88），国朗/畅行触摸屏平台，无需登录",
      "接口族：POST TouchScreen/GetLineInfoByLine（全量线路）、GET TouchScreen/GetLineStationGpsData（站点+实时车辆）、POST TouchScreen/GetStationName（站名联想）",
      "实时数据很全：车牌（VehicleLicence，如 皖J90021）、当前站、站序、经纬度、运营状态都有",
      "车辆坐标是 GPS 原始 WGS-84，需转 GCJ-02（用 客运中心 与 OSM 实测点校准过，见说明书 4.9）",
      "站点没有坐标（Longitude/Latitude 全 0），由 data/dump-07 + 高德 POI 离线核对补齐；到站预测接口 GetLinePlanInfos 在本部署 404，故 arrivals=false",
      "本机直连 DNS 会被污染、需系统代理；Worker 侧取决于 Cloudflare 出口能否直连该 IP",
    ],
  },
  {
    id: "08",
    name: "黄山城际公交公司",
    short: "城际公交",
    family: "hengyu",
    status: "live",
    entry: "https://tsgj.weixin4bus.com:50006/LineServer/weiXin/LinePageStyle.jsp",
    baseUrl: "https://tsgj.weixin4bus.com:50006/LineServer/",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: true, stationSearch: false },
    coverage: "黄山市区↔休宁/歙县（5 条：5001/5002/6001/6002/6006）",
    notes: [
      "与 04 同一套恒宇系统，端口 50006",
      "SumComeTimeA 的独立主机是 223.247.206.128:50004（04 为 114.98.232.234:50004）",
    ],
  },
  {
    id: "09",
    name: "黄山市黄山区公共交通有限公司",
    short: "黄山区",
    family: "diiing",
    status: "live",
    entry: "微信小程序「黄山区掌上公交」（wxe16aa6801284389c）→ https://hs.diiing.cn:9443/api",
    baseUrl: "https://hs.diiing.cn:9443/api",
    coverage: "太平城区（17 条物理线路，站点级实时到站；坐标由源站下发，只有部分线路的站点带坐标）",
    supports: { lines: true, lineDetail: true, vehicles: true, arrivals: false, stationSearch: true },
    notes: [
      "逆向自微信小程序（uni-app），匿名 POST JSON，cityId=341000（源码字面量 341e3）",
      "⚠️ curStop/nearestStop 与车辆无关——是服务端算的'离请求坐标最近的站'（换坐标即变，已判定性实验证实）；stopCode 传入时 curStop 回显该站。切勿当车辆位置用",
      "实际实时能力 = 站点中心到站状态：routeDetail 传用户所选站的 stopCode → buses[0].model（0=已到站/1=即将到站/4=不在运营时间/98=等待发车/99=暂无信息）+ arriveTime",
      "model∈{4,98,99} 时 buses 数组是占位结构，勿当真实车辆数；收班后查询返回的是占位而非末班快照",
      "hs.diiing.cn:9443 是自签/弱证书域：不要用进程级 NODE_TLS_REJECT_UNAUTHORIZED=0（会削弱所有源 TLS），只给 09 的 fetch 挂自定义 Agent 或经反向代理终结 TLS；Cloudflare Workers 默认拒绝该证书，部署需中转",
      "站点坐标来自 stop/near（按 stopCode join）：2026-10-22 实测 169 个线路站点里 41 个能取到坐标，其余按无坐标显示；线路走向已由 scripts/build-polylines-09.ts 生成 30 个方向（polyline-09.ts）",
      "完整逆向档案：F:\\Program\\Huawei\\docs\\黄山区公交逆向收获.md（含判定性实验记录与接入指引）",
    ],
  },
];

export const COMPANY_MAP: ReadonlyMap<string, CompanyMeta> = new Map(COMPANIES.map((c) => [c.id, c]));

export function getCompanyMeta(id: string): CompanyMeta | undefined {
  return COMPANY_MAP.get(id);
}

/** 前端展示顺序：城区 → 徽州区 → 歙县 → 休宁 → 祁门 → 城际 → 黄山区（只列 live 源） */
export const COMPANY_ORDER: readonly string[] = ["01", "02", "04", "05", "07", "08", "09"];

export function sortCompanies<T extends { id: string }>(items: readonly T[]): T[] {
  const rank = new Map(COMPANY_ORDER.map((id, index) => [id, index]));
  return [...items].sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99));
}
