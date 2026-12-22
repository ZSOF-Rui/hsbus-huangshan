# HSBus 数据源交接汇总（2026-11-06）

> 面向接手的人/Agent：一页看懂 9 家公交源的地址、鉴权、接口、字段格式、坑与密钥位置。
> 事实来源：`packages/core/src/companies.ts`（地址唯一真源）+ 各 `providers/*.ts`（实现）+ `fixtures/`（实测样本）。
> 现状：**7 家 live（01/02/04/05/07/08/09），2 家不可用（03/06）**；数据采集已于 2026-10-30 按用户要求停止（pause 标记 + 看门狗禁用），查询站本身不受影响。

---

## 0. 最快上手

```bash
# 本地起 API（只读查询，不写库）
pnpm dev:api                  # 默认 8787，见 apps/worker/scripts/dev-server.ts

# 一次看全 7 家线路（慢，但最直观）
curl 'http://127.0.0.1:8787/api/lines?company=all'

# 单家单线
curl 'http://127.0.0.1:8787/api/lines?company=07'
curl 'http://127.0.0.1:8787/api/line?company=04&lineId=6002&direction=0'
curl 'http://127.0.0.1:8787/api/realtime?company=01&lineId=7cf938a5bb074d63b6fd9e53ff6fdd92&direction=0'

# 健康检查（deep=1 会并发探测各家，单家预算 10s）
curl 'http://127.0.0.1:8787/api/health?deep=1'
```

生产：`PORT=8080 pnpm start`（`apps/worker/scripts/server.ts`，前端静态站 + `/api` 同进程）。
云端**不要用 Cloudflare Workers**：04(`:8048`)、07(`:280`)、08(`:50006`) 都是非标准端口，Workers 的 fetch 只支持 80/443。

---

## 1. 密钥与配置

| 用途 | 环境变量 / 位置 | 说明 |
|---|---|---|
| 高德地图 JS API（网页/桌面地图） | `VITE_AMAP_KEY` + `VITE_AMAP_SECURITY_CODE` | 仅通过构建环境或 CI Variables 注入，不写入仓库；桌面版由用户在启动设置里填写 |
| 高德 Web 服务（离线坐标/路径脚本） | `AMAP_WEB_KEY` | 仅放脚本环境变量，禁止提交 |
| 01 源站登录 | `HSBUS_01_LOGIN_USER` / `HSBUS_01_LOGIN_PASSWORD` | 仅通过运行环境注入；公开仓库不含任何源站登录凭据 |
| 02 / 04 / 05 / 07 / 08 / 09 | 无需配置 | 02 动态换 token，其余为匿名只读接口 |


## 2. 九家总表

| id | 公司 | 平台家族 | baseUrl | 鉴权 | 线路 | 车辆 | 到站 | 搜站 | 坐标系 |
|---|---|---|---|---|---|---|---|---|---|
| 01 | 黄山市公共交通 | uni-app + api-gateway | `https://p8989.huangshangongjiaobj.com/api-gateway/` | 表单登录换 token | 源 46 / 展示 32 | ✅ 车牌+GPS | ✅ | ✅ 2808 站 | GCJ-02 |
| 02 | 徽安行（徽州区） | 大道掌上公交 | `http://app.ahxdbus.cn/api` | `getToken` 免登录 | 23 条 / 46 向 | ✅ | ❌ | ✅ | GCJ-02（另给 BD-09） |
| 03 | 歙县城市 | 天迈 waitbus | 无（302 内网） | — | ❌ | ❌ | ❌ | ❌ | — |
| 04 | 歙县杭徽 | 恒宇 LineServer | `http://114.98.232.234:8048/LineServer/` | 免登录（握手 JSESSIONID） | 33 条 / 66 向 | ✅ BD-09 | ✅ `SumComeTimeA` | ❌ | BD-09→GCJ-02 |
| 05 | 休宁 | ASP.NET MVC | `http://wx.xiuningpublictransport.com` | 免登录 | 23 条 | ❌（站级「N 辆车」） | ✅ 站行文本 | ✅ | 无坐标 |
| 06 | 黟县 | 天迈 waitbus | 无（302 内网） | — | ❌ | ❌ | ❌ | ❌ | — |
| 07 | 祁门 | 国朗/畅行触摸屏 | `http://wx.qmxgj.com:280/Interact/` | 免登录 | 44 条 / 88 向 | ✅ WGS-84 | ❌ 404 | ✅ | WGS-84→GCJ-02 |
| 08 | 黄山城际 | 恒宇 LineServer | `https://tsgj.weixin4bus.com:50006/LineServer/` | 免登录（握手 JSESSIONID） | 5 条 / 10 向 | ✅ BD-09 | ✅ `SumComeTimeA` | ❌ | BD-09→GCJ-02 |
| 09 | 黄山区 | diiing（小程序） | `https://hs.diiing.cn:9443/api` | 免登录 POST JSON | 17 条 / 34 向 | ⚠️ 站点级到站状态 | ⚠️ 同上 | ✅ 带 GCJ 坐标 | GCJ-02 |

坐标覆盖（按源站站名计）：04=350/395、05=298/341、07=321/382、08=111/112；09 的 169 个线路站点中 41 个有源站坐标。
线路走向（高德驾车规划近似）：04=36、05=44、07=88、08=10、09=30 个方向。

---

## 3. 统一约定（写新代码前必读）

1. **方向**：全项目 `0=上行`、`1=下行`。各家源站编号不同，适配器内已转换：
   - 01 原样 0/1；02 `1→0`、`2→1`；07 `1→0`、`2→1`。
   - 04/08 源站 `direct/sxx`：`0=下行→1`、`1=上行→0`。站点表 `xx` 列 = 下行顺序，上行 = `xx` 列倒序重编号；源站 `sx` 列是 `xx` 的副本，别直接用。
   - 05 `IsUp=True→0`、`False→1`。
2. **坐标**：对外一律 GCJ-02。02 取 `longitude/latitude`（GCJ），忽略 `bdlog/bdlat`；04/08 `bd09ToGcj02`；07 `wgs84ToGcj02`（原始点留在 `Vehicle.extra.rawPoint`）。无坐标站用 `{lng:0,lat:0}` + `extra.noCoord=true`，前端跳过打点。
3. **对外主键**：`LineSummary.id = ${company}:${nativeId}:${direction}`；`StationInfo.id` 各家规则见第 4 节。
4. **时间**：源站首末班保留原文（`07:10`/`6:00`）；实时数据带 `capturedAt`（抓取时刻）、`recordedAt`（源站自带时间，如有）。
5. **数值**：经纬度一律 number；源站字符串在适配器内 `parseFloat`。
6. **响应信封**（聚合网关）：成功 `{ok:true,data,meta}`，失败 `{ok:false,error,meta}`；错误码 `BAD_REQUEST/NOT_FOUND/UPSTREAM/TIMEOUT/INTERNAL/UNSUPPORTED`。

---

## 4. 逐家接口与数据格式

### 4.1 01 黄山市公共交通（uni-app + api-gateway）

- 入口：`https://p8989.huangshangongjiaobj.com/web-ui/h5/#/pages/realtime/realtime`
- 鉴权：`POST home/api/home/login_rs_wx`（form：`userName=<HSBUS_01_LOGIN_USER>&password=<HSBUS_01_LOGIN_PASSWORD>&domainCode=hsgj`）→ `{"code":0,"value":"<32位token>"}`；后续请求头 **`Authorization: token <token>`**（前缀是 `token`，不是 `Bearer`）。token 缓存 600s，业务异常时重登。公开仓库不包含登录凭据，需由运行环境注入。

| 方法 | 路径 | 参数 | 返回要点 |
|---|---|---|---|
| GET | `resource/api/BaseData/GetAllLine` | — | `{code:0,value:[46条]}`；每条含 `LineId/LineName/AliasName/MFirstTime/MLastTime/SFirstTime/SLastTime/UpStationList/DownStationList` |
| GET | `resource/api/BaseData/GetLineInfo` | `lineId=<GUID>` | 约 128KB；`isStation=1` 站点、`0` 轨迹点；服务端忽略 direction，按 `UpStationList/DownStationList` 自己取 |
| GET | `forecast/api/RealData/GetLineVehicle` | `lineId=<GUID>&direction=0\|1` | 缺 direction 直接 `code:503`；有车元素见下 |
| GET | `forecast/api/BusApp/GetVehicleByStationId` | `stationId=<GUID>` | `value.StationVehicles[].RealVehicleList[]`，元素结构同上 |
| GET | `forecast/api/BusApp/GetVehicleByStationFuzzy` | `stationName=<utf8>` | 约 997KB，2808 个站点对象；必须缓存 |
| GET | `forecast/api/RealData/GetLineAllDepartTime` | `lineId` | 实测 503，未用 |

有车字段（2026-10-21 白天实测）：
```json
[{"CurrentStationId":"...","CurrentStationName":"...","PreviousStationName":"...","DeviceId":"...",
  "Longitude":118.33,"Latitude":29.83,"VehicleLicence":"皖J90001","VehicleNo":"90001"}]
```
- 映射：`plate=VehicleLicence`、`id=VehicleNo`、`point=Longitude/Latitude`（已是 GCJ-02）。
- 首末班方向：`M*`=上行(0)、`S*`=下行(1)。
- 坑：`GetAllLine` 的 `isStation` 恒为 0，别拿它过滤；线路 id 是 32 位 GUID，不是线路号；展示时过滤「老系统/徽州区/屯休公交/屯歙公交」后是 32 条。
- 站点 id 规则：`StationId`（GUID）。

### 4.2 02 徽安行（大道掌上公交）

- 入口：`http://app.ahxdbus.cn/qroute`；接口 `http://app.ahxdbus.cn/api`；只服务徽州区 `areaCode=341004`。
- 鉴权：`GET /bus/index/getToken` → `{"code":200,"data":{"token":"<uuid>"}}`，后续请求头 `token: <uuid>`，缓存 300s。

| 方法 | 路径 | 参数 | 返回要点 |
|---|---|---|---|
| GET | `/bus/line/get/areaCode` | `areaCode=341004` | 23 条记录，每条含 `line{...}` + `info[{lineId,lineCode,lineName,direction:1\|2,...}]` → 46 个方向 |
| GET | `/bus/line/get/details` | `areaCode&lineId&direction=1\|2` | `data.busLine` + `data.busStations[]`（`siteName/sitenum/longitude/latitude` GCJ，`bdlog/bdlat` BD） |
| GET | `/bus/line/get/lineCars` | `areaCode&lineCode=<8001等>&direction=` | 实时车辆；**用 lineId 顶 lineCode 会 400** |
| GET | `/bus/station/get/siteNameLike` | `areaCode&siteName` | 站点模糊 |
| GET | `/bus/line/get/lineName` | `lineName` | 按名查线路 |
| GET | `/bus/area/get/all` | — | 探测其他区是否开通 |

实时车辆格式（白天实测）：
```json
[{"id":1,"areaid":341004,"vehicleid":...,"line":8001,"biztype":1,
  "sno":8,"gpslat":118.32,"gpslon":29.83,"bugtag":"hz008","time":"...","iostatus":...}]
```
- ⚠️ **`gpslat` 实际是经度、`gpslon` 是纬度**（源站字段名反写，适配器已纠正）。
- `sno`=站序；`bugtag`=自编号（当车号）；`biztype` 1/2=方向（1→上行0，2→下行1）。
- 坑：`details` 缺 `direction` → 400；错误体 `{timestamp,status,error,message,path}`；无站点级到站预测。
- 站点 id 规则：`busStations[].id`（24 位 hex）。

### 4.3 04 歙县杭徽 / 08 黄山城际（恒宇 LineServer）

- 入口：04 `http://114.98.232.234:8048/LineServer/weiXin/LinePageStyle.jsp`；08 `https://tsgj.weixin4bus.com:50006/LineServer/weiXin/LinePageStyle.jsp`
- 鉴权：免登录；适配器先 `GET WeiXin.action` 拿 `JSESSIONID` 缓存 300s（多数接口裸调也 200，但握手更稳）。
- 线路：04=33 条、08=5 条；`04` 有 15 条线路源站站点页返回 0 站（931/936/932/8001…），首页起终点显示「未知」是如实反映。

| 方法 | 路径 | 参数 | 返回要点 |
|---|---|---|---|
| GET | `WeiXin!goToLinePage.action` | — | **必须跟随 302** → `LinePageStyle.jsp` 线路列表（04 49KB / 08 9.5KB） |
| GET | `WeiXin!getStation.action` | `lineCode&lineName=<utf8 pct>` | 实时运行图 HTML（36KB），站点分 `bus_stop_xx`（下行）/`bus_stop_sx`（上行），无经纬度 |
| GET | `WeiXin!getBusPosition.action` | `width&lineCode&direct=0\|1&num&maxSize` | `["站序,车号",…]`；`''`/`'400'` = 无车；无坐标 |
| GET | `WeiXin!getLineTime.action` | `lineCode` | `"00:00,00:00"` = 下行/上行下一班 |
| GET | `BusRefreshAction!getBusList.action` | `line=<code>` | **实时车辆**，JS 数组字面量；夜间 `[]` |
| GET | `BusOnLine!QueryStation.action` | `station=<utf8>` | **实测不可用**（500/挂起）→ 不支持搜站 |
| GET | `http://<预测主机>:50004/SumComeTimeA` | `xl=<code>&sxx=0\|1&zd=<站序>` | JSONP `({"Bus":"","Time":""})`；04 主机 `114.98.232.234:50004`，08 `223.247.206.128:50004` |

实时车辆格式（白天实测）：
```js
[{lineCode:"901", lon:118.43, lat:29.87, sxx:1, Speed:23, busCode:"...", passStation:7, cph:"", isTravel:1, ...}]
```
- 坐标 **BD-09** → `bd09ToGcj02(lon,lat)`；`stopIndex=passStation`（上行按 `N+1-passStation` 换算）；`plate=busCode`（`cph` 长期空，UI 标「车号」）。
- 方向：`sxx` 0→下行(1)、1→上行(0)；`SumComeTimeA.sxx` 同编号。
- 站点 id 规则：`${lineCode}#${direction}#${seq}`（源站无稳定站 id）。

### 4.4 05 休宁（ASP.NET MVC）

- 入口：`http://wx.xiuningpublictransport.com/Line/LineList?DomainId=1`
- 形态：服务端渲染 HTML，整页 20s 自刷新；无 meta charset 但实际 UTF-8。

| 方法 | 路径 | 参数 | 返回要点 |
|---|---|---|---|
| GET | `/Line/LineList` | `DomainId=1` | 23 条线路（45KB） |
| GET | `/Line/LineResult` | `LineName=<名或号>&IsUp=True\|False` | 40KB；含方向/首末班/站行；实时在每站行 `cell-2`（N 辆车）与 `cell-4`（车牌） |
| GET | `/StationPoint/StationList` | `stationName=<站名>` | 经过该站的线路（7KB） |

- **无车辆 GPS**：实时是站点级文本，适配器合成「站点有车」而非车辆位置；`arrivals` 能力位为 false（无分钟级 ETA）。
- 坐标：页面不输出经纬度；站点坐标由离线表 `providers/data/xiuning-station-coords.ts` 按站名补全（298/341）。
- 坑：务必限速（每次查询都渲染整页）；解析用 `packages/core/src/text.ts`。
- 站点 id 规则：`${lineName}#${direction}#${seq}`。

### 4.5 07 祁门（国朗/畅行触摸屏）

- 入口：`http://wx.qmxgj.com:280/Interact/touchscreen/MenuLeft?...`；接口前缀 `/Interact/TouchScreen/`（**大小写与页面路径不同**）。
- 鉴权：免登录。本机运营商 DNS 可能污染 → 本地探针加 `--proxy=http://127.0.0.1:7890`；公网 DNS 正常。

| 方法 | 路径 | 参数 | 返回要点 |
|---|---|---|---|
| POST | `/Interact/TouchScreen/GetLineInfoByLine` | form：`lineName=&domainId=false&factoryType=&factoryTypeSort=` | 88 条 = 44 线 × 2 向；含 `LineId(32hex)/AliasName/Name/Direction/StartPoint/EndPoint/首末班/UpLength/DownLength` |
| GET | `/Interact/TouchScreen/GetLineStationGpsData` | `lineid&direction=1\|2&domainId=false` | `lineGpsList` 是**字符串形式的 JS 数组**；`lineStationInfos[]` 站点（坐标全 0） |
| POST | `/Interact/TouchScreen/GetStationName` | form：`stationName=&domainId=false` | 站名联想数组 |
| GET | `/Interact/TouchScreen/GetLineInfosByStation` | `stationName&domainId=false` | 3.7MB，未用于实时 |
| — | `GetLinePlanInfos` / `touchscreen/mapindex` | — | 本部署 404（无到站预测/地图） |

实时车辆格式（`JSON.parse(lineGpsList)` 之后）：
```json
[{"LineName":"1路","LineId":"...","VehicleNo":"9001","VehicleLicence":"皖J90021",
  "CurrentStationName":"...","SequeNum":5,"Longitude":117.679555,"Latitude":29.86405,
  "IsOperate":true,"CongestedState":0}]
```
- 坐标 **WGS-84** → `wgs84ToGcj02`；`plate=VehicleLicence`；`stopIndex=SequeNum`；`id=VehicleNo ?? DeviceId`。
- 坑：源站偶发慢（首次 7.98s、随后 0.55s）→ 线路表必须缓存 1h，health 单家预算 10s。
- 站点 id 规则：`${LineId}#${direction}#${SequeNum}`。

### 4.6 09 黄山区（diiing，小程序逆向）

- 入口：微信小程序「黄山区掌上公交」（`wxe16aa6801284389c`）→ `https://hs.diiing.cn:9443/api`
- 形态：匿名 POST JSON；成功判定 `retcode === "0"`；`cityId=341000`（源码字面量 `341e3`）；`radius ≤ 5000`；`retcode 107` = 线路不存在。
- **TLS 是自签/弱证书**：只给 09 的 fetch 挂 `rejectUnauthorized:false` 的自定义 Agent，**禁止**进程级 `NODE_TLS_REJECT_UNAUTHORIZED=0`；curl 用 `-k`；Workers 默认拒绝，需要反代终结 TLS。

| 方法 | 路径 | 请求体 | 返回要点 |
|---|---|---|---|
| POST | `/boardapp/mini/route/combobox/search` | `{cityId,lat,lon,radius,routeName:"",status:1,page:1,pageSize:100}` | 空 `routeName` = 全量 34 条（17 物理线 × 双向，每方向独立 `routeCode`） |
| POST | `/boardapp/mini/stop/near` | `{cityId,lat,lon,radius,page,pageSize,routeName:""}` | 144 个站点，`coordinate:"lng,lat"` 为 GCJ-02 |
| POST | `/boardapp/mini/route/detail` | `{cityId,lat,lon,routeCode,stopCode}` | 线路详情 + `stops[]` + `buses[]`；传 `stopCode` 时 `buses[0].model` 是该站的到站状态 |
| POST | `/boardapp/mini/route/timetable/brow` | `{cityId,routeCode}` | 全天班次 `[{id,startTime:"08:10"}]` |
| POST | `/boardapp/mini/stop/brow` | 需 token | 站点详情（未接） |
| POST | `/safept/users/user/authorize` | — | 换 token（未接） |

线路详情样例：
```json
{"retcode":"0","data":{
  "routeCode":"59","reverseRouteCode":"68","routeName":"10路 洋田专线",
  "origin":"洋田","terminal":"市政转盘","firstBus":"08:10:00","lastBus":"16:03:00",
  "stops":[{"stopCode":"200301","stopName":"洋田","seqNo":1,"curStop":false,"onStopBus":false}],
  "buses":[{"licensePlate":null,"model":"4","last":null,"arriveTime":""}]}}
```

- ⚠️ **`curStop` 不是车辆位置**：它是服务端算的「离请求坐标最近的站」，换坐标就变（换北京坐标也能“定位”到市政转盘），已用判定实验证伪，禁止用来合成车辆。
- 真实能力 = **站点中心到站状态**：`routeDetail` 传用户所选站的 `stopCode` → `buses[0].model`（`0`已到站 / `1`即将到站 / `2`末班提示 / `4`不在运营 / `98`等待发车 / `99`暂无信息）+ `arriveTime`。`model∈{4,98,99}` 时 `buses` 是占位结构，别当车辆数。
- 适配器 `getVehicles()` 对每个站并发查 `model`，只把 `0/1` 合成「站点级车辆卡片」（`extra.stationLevel=true`），运营外自然为空——这是如实展示，不是 GPS 轨迹。
- 站点坐标：按 `stopCode` join `stop/near` 的结果；169 个线路站点里 41 个有坐标，其余无坐标显示。
- 站点 id 规则：`${nativeId}#${direction}#${seq}`；`nativeId` 取方向 0 的 `routeCode`，反向用 `reverseRouteCode`。

### 4.7 03 歙县城市 / 06 黟县（不可用，天迈 waitbus）

- 03：`https://osoc.tiamaes.com/shexian/...`；`/waitbus/public/lines` → **302 `http://192.168.236.77:20007/waitbus/login.html`**（内网 IP），`usercenter` 503。
- 06：`https://zhuanfa.tiamaes.com/yixian/...`；同样 302 `http://192.168.235.99:20007`。
- 结论：平台部署缺陷，公网匿名拿不到 token；静态壳 200 不代表可用。复活条件：`/waitbus/public/*` 不再指向内网。
- 前端只展示原因，不伪造数据（`companies.ts` 的 `status:"unavailable"` + `reason`）。

---

## 5. 聚合网关（自己调用优先用它）

| 路由 | 参数 | 返回 |
|---|---|---|
| `GET /api/health` | `deep=1` 可选 | 版本/时间/各公司概要；deep 并发探测（单家 10s） |
| `GET /api/companies` | — | 9 家元数据（含不可用原因、能力位） |
| `GET /api/lines` | `company=01\|all`、`q=`、`refresh=1` | `LinesData`（聚合模式部分失败进 `meta.partial`） |
| `GET /api/line` | `company`、`lineId`(nativeId)、`direction=0\|1` | `LineDetail`（站点+轨迹） |
| `GET /api/realtime` | `company`、`lineId`、`direction` | `RealtimeData`（车辆） |
| `GET /api/live` | `company=all`、`full=1`、`offset`、`limit` | 全城实时总览；默认 20s 缓存，`full=1` 60s |
| `GET /api/station` | `company` + `stationId` 或 `stationName` | `StationQueryData`（到站/在车） |
| `GET /api/search` | `q=`、`company=all` | `SearchData`（站点+线路名） |
| `OPTIONS *` | — | 204 + CORS |

缓存与限速（代码值，`packages/core/src/cache.ts` + `apps/worker/src/response.ts`）：

| 数据 | 内核 TTL | HTTP Cache-Control |
|---|---|---|
| 线路列表 / 详情 | 3600s | `max-age=300, stale-while-revalidate=600` |
| 实时车辆 | 8s | `max-age=5, stale-while-revalidate=10` |
| 到站 | 15s | `max-age=10, stale-while-revalidate=20` |
| 站点模糊 | 300s | `max-age=300, stale-while-revalidate=600` |
| token（01/02） | 600s / 300s | — |
| 04/08 会话 | 300s | — |

请求级超时 12s；5xx/网络错误重试 1 次（250ms 退避）；同一 key 单飞；**不做后台全量轮询**。

统一模型字段（`packages/core/src/types.ts`）：
- `LineSummary(id,company,nativeId,code?,name,alias?,direction,startStation?,endStation?,firstTime?,lastTime?,price?,realtime,updatedAt?,extra?)`
- `LineDetail(+polyline,stations)`
- `StationInfo(id,nativeId,name,point,seq,extra?)`
- `Vehicle(id,company,lineId?,lineName?,plate?,point,direction,stopIndex?,currentStationId?,currentStationName?,previousStationName?,speed?,recordedAt?,capturedAt,extra?)`
- `Arrival(company,lineId?,lineName?,stationId?,stationName?,direction?,vehicleId?,plate?,etaSeconds?,etaText?,distanceM?,stopIndex?,capturedAt)`

---

## 6. 验证与排障

```bash
pnpm probe                      # scripts/probe-live.ts：走适配器看统一模型产出
node scripts/probe-live.ts --verbose
node scripts/probe-live.ts --proxy=http://127.0.0.1:7890   # 07 本机 DNS 污染时

pnpm typecheck && pnpm test     # core/worker/web 三包
```

排障顺序：
1. 连不上源站 → 先核对 `companies.ts` 地址（**不要手抄 IP/端口**）；404=路径错，超时再查网络。
2. 页面没数据 → `/api/health?deep=1` 看哪家失败；单测/fixture 是否与源站一致。
3. 地图没线 → 对应 `providers/data/polyline-*.ts` 是否为空（站点坐标 <2 个会跳过）。
4. 05 没有实时车辆 GPS → 正常，站点级合成。
5. 09 报 TLS → 只给 09 挂自定义 Agent 或用反代，别全局关校验。

---

## 7. 已知坑与风险

| 级别 | 项 | 处置 |
|---|---|---|
| P1 | 07 本机 DNS 可能污染 | 本地加 `--proxy`；云端部署后实测 `GET /api/lines?company=07` |
| P1 | 09 自签证书 | 单源自定义 Agent / 反代；Workers 不可直连 |
| P1 | 04/07 站点无坐标、05 全无坐标 | 保持 `{0,0}+noCoord`，UI 降级为列表；离线表补齐 |
| P1 | 04 有 15 条线路源站 0 站 | 如实显示「未知」，不编造站序 |
| P2 | 02 `gpslat/gpslon` 反写 | 已在适配器纠正，新代码勿按字段名直用 |
| P2 | 04/08 `SumComeTimeA.Time` 语义未最终确认 | 只在有非空样本时展示，标为参考 |
| P2 | 05 无分钟级 ETA | `arrivals=false`，展示「N 辆车 + 车牌」 |
| P2 | 09 `curStop` 易误用 | 只信 `routeDetail + stopCode → model`，禁用 `curStop` 合成车辆 |
| P2 | Workers 非标端口 | 04/07/08 必须跑 Node 服务器或中转 |

---

## 8. 与旧文档的差异（重要）

| 项 | 旧状态（2026-10-21） | 现状（2026-11-06） |
|---|---|---|
| 09 黄山区 | 未接入 | **已接入并 live**：站点级到站状态，17 条线路 / 34 个方向 |
| 07 祁门 | 刚恢复、风险未闭环 | 已稳定使用；`GetLinePlanInfos` 仍 404 |
| 可实时集成数 | 6 家 | **7 家**（01/02/04/05/07/08/09） |
| 01 展示线路 | 46 条 | 过滤后 32 条 |


## 9. 合规边界

- 个人学习/研究用途，不商用、不转售数据；对源站限速 + 缓存，不做后台轮询。
- 只读公开查询接口；不绕过鉴权、不压测、不枚举用户数据。
- 若源站明确拒绝接入，应停止接入并如实展示不可用原因。


## 10. 文件地图

| 内容 | 路径 |
|---|---|
| 源站地址唯一真源 | `packages/core/src/companies.ts` |
| 各家族适配器 | `packages/core/src/providers/{uni-app01,dadao02,hengyu,xiuning05,guolang07,diiing09}.ts` |
| 坐标转换 | `packages/core/src/coord.ts` |
| 统一模型 / 网关契约 | `packages/core/src/types.ts`、`packages/core/src/api.ts` |
| TTL / 单飞 | `packages/core/src/cache.ts` |
| 网关路由 | `apps/worker/src/router.ts`、`apps/worker/src/handlers/*` |
| 实测样本 | `fixtures/{01,02,04,05,07,08}/`、`fixtures/live-2026-10-20/` |
| 探针 | `scripts/probe-live.ts` |
| 离线坐标/走向管线 | `scripts/dump-stations.ts` → `build-data-from-dump.ts` → `fill-line-ends.ts` → `build-polylines.ts`、`geocode-stations.ts` |
