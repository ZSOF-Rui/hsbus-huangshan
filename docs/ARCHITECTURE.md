# 架构说明

## 1. 总览

```
浏览器（GitHub Pages / 本地）
  │  /api/*（VITE_API_BASE）
  ▼
apps/worker：createApp() —— 路由 / 参数校验 / 缓存 / 超时 / 错误映射
  ▼
packages/core：7 个平台适配器 + 统一模型 + 坐标转换 + 内存 TTL 缓存
  ▼
源站（01/02/04/05/07/08/09） + 离线坐标/折线数据
```

同一份网关代码有两种运行方式：

- **Node 生产服务器**（`apps/worker/scripts/server.ts`）：同时托管 `apps/web/dist` 静态站与 `/api`，支持任意端口出站，能覆盖全部 7 家源。
- **Cloudflare Workers**（`apps/worker/src/index.ts`）：fetch handler，只支持标准端口 80/443，因此 04/07/08 在 Workers 上不可用（用 `DISABLED_COMPANIES=04,07,08` 禁用并在界面如实标注原因）。

## 2. 仓库分层

### `packages/core`（零依赖内核）

| 文件/目录 | 职责 |
|---|---|
| `types.ts` | 统一领域模型：公司、线路、站点、车辆、到站、坐标系约定 |
| `api.ts` | API 响应信封与各接口数据类型 |
| `adapter.ts` | `BusAdapter` 接口：`listLines / getLine / getVehicles / searchStations? / getStationArrivals?` |
| `companies.ts` | 9 家公司元数据、源站地址、能力位、排序（源站地址唯一真源） |
| `registry.ts` | 公司 → 适配器工厂 |
| `providers/*.ts` | 7 家适配器实现（见下） |
| `coord.ts` | BD-09 / WGS-84 → GCJ-02 转换 |
| `cache.ts` | `MemoryTtlCache`，支持 TTL 与并发单飞 |
| `http.ts` / `errors.ts` | 统一 fetch、超时与错误分类 |
| `parse/*`、`text.ts` | JSONP、JS 字面量、HTML/文本解析 |
| `prediction/*` | 监测/预测辅助算法（不进入对外 API 契约） |
| `providers/data/*.ts` | 离线站点坐标、dump、折线（脚本生成） |

### `apps/worker`（网关）

- `src/app.ts`：依赖注入、方法校验（仅 GET/OPTIONS）、超时预算（请求 12s）、统一响应与日志。
- `src/router.ts`：8 条 GET 路由。
- `src/handlers/*`：`health / companies / lines / line / realtime / live / station / search`。
- `src/params.ts`：参数校验、公司范围、`direction` 0/1、`refresh`、查询归一化。
- `src/cache.ts`：缓存 + 单飞包装。
- `src/response.ts`：`{ ok, data | error, meta }`、CORS、Cache-Control。
- `scripts/server.ts`：Node 生产服务器（静态文件 + SPA 回退 + `/api`，支持 gzip、`STATIC_DIR`）。
- `scripts/dev-server.ts`：本地开发网关（默认 8787）。

### `apps/web`（前端）

- React 18 + Vite 6 + `@amap/amap-jsapi-loader`。
- 路由（hash）：`#/` 线路总览、`#/live` 实时车辆、`#/line/:company/:lineId/:direction` 线路详情、`#/station/:keyword` 站点查询、`#/about` 关于。
- 视图：`OverviewView`、`LiveBoardView`、`LineDetailView`、`StationView`、`AboutView`。
- 地图：`components/MapPanel.tsx`；无 Key 或加载失败时降级为列表。
- 交互细节：公司 Tab 选择与滚动位置记忆（sessionStorage）、实时看板分页追加、详情页返回来源列表、方向切换不重建页面。
- 方向：数据层 `0=上行 / 1=下行`；前端 `directionLabel` 按产品要求展示为 `0→下行 / 1→上行`；01 的 21 路在适配器内单独翻转以对齐高德官方方向。

### `desktop`（可选桌面版源码）

- Electron 主进程 `main.cjs`：首次无 Key 时打开 Key 设置窗口；保存后启动内置 Node 网关并打开本地页面。
- `key-form.html`：要求填写高德 JS API Key + 安全密钥，实际加载地图校验后才通过 IPC 保存到 `%APPDATA%\HSBus\config.json`。
- `launcher/Program.cs`：C# 单文件启动器，内嵌 LZMA 压缩的 Electron 运行时与 `7za.exe`；首次运行解压到第一个可写目录。
- `pack-single.mjs`：组装运行时 → 压缩 → 编译单文件 exe；产物不内置任何 Key。

## 3. 8 个 API 接口

统一响应：

```json
{ "ok": true, "data": {}, "meta": { "fetchedAt": "ISO8601", "durationMs": 12, "cached": false } }
{ "ok": false, "error": { "code": "UPSTREAM", "message": "..." }, "meta": {} }
```

| 接口 | 参数 | 说明 |
|---|---|---|
| `GET /api/health` | `deep=1` | 网关存活；`deep=1` 并发探测各家（单家 10s 预算） |
| `GET /api/companies` | — | 9 家公司元数据（含 unavailable 原因） |
| `GET /api/lines` | `company`（缺省/all）、`q`、`refresh` | 线路列表（按公司返回方向级 `LineSummary`） |
| `GET /api/line` | `company`、`lineId`、`direction`（0/1）、`refresh` | 线路详情：站点 + 折线 |
| `GET /api/realtime` | `company`、`lineId`、`direction`、`refresh` | 单线路实时车辆 |
| `GET /api/live` | `company`、`refresh`、`full=1`、`offset`、`limit` | 公司级车辆看板/分页扫描 |
| `GET /api/station` | `company`、`stationId` 或 `stationName`、`refresh` | 站点到站/车辆 |
| `GET /api/search` | `company`、`q`、`refresh` | 站名/线路搜索（每家最多 20 条） |

错误码：`BAD_REQUEST`(400)、`NOT_FOUND`(404)、`UNSUPPORTED`(404/501)、`UPSTREAM`(502)、`TIMEOUT`(504)、`INTERNAL`(500)。

缓存：线路/详情 1h、实时车辆 8s、到站 15s、站名搜索 300s；`/api/live` 20s（`full=1` 60s）。HTTP `Cache-Control` 与内核 TTL 对齐。

## 4. 数据源适配器

| 公司 | 家族 | 坐标 | 关键点 |
|---|---|---|---|
| 01 黄山公交 | uni-app api-gateway | GCJ-02 | 登录换 token（凭据由运行环境注入）；GUID 线路；隐藏 14 条历史/重复线路；21 路方向翻转 |
| 02 徽安行 | 大道 | GCJ-02（另有 BD-09） | `getToken`；`gpslat/gpslon` 字段反写需交换；`lineCode`/`lineId` 区分 |
| 04 歙县杭徽 / 08 城际 | 恒宇 LineServer | BD-09→GCJ-02 | 先 `WeiXin.action` 握手拿 JSESSIONID（300s 单飞）；302 跟随 |
| 05 休宁 | ASP.NET MVC | 无原生坐标，离线补全 | 服务端渲染 HTML；到站在站行单元格；站级合成车辆卡片（非 GPS） |
| 07 祁门 | 国朗/畅行触摸屏 | WGS-84→GCJ-02 | `/Interact/TouchScreen/*`；`lineGpsList` 二次 JSON 解析；站点无坐标；本机偶发 DNS 污染可用代理 |
| 09 黄山区 | diiing 小程序 | GCJ-02 | 匿名 POST JSON；`curStop` 是最近站不是车辆位置；仅站点到站状态 `model`；弱 TLS 证书需单源处理 |
| 03/06 | tiamaes waitbus | — | 接口 302 到内网，公网不可达，标 unavailable |

详见 [DATA-SOURCES.md](DATA-SOURCES.md)。

## 5. 外部数据与离线产物

- 站点坐标：`providers/data/xiuning-station-coords.ts`、`dump-*.ts` 等；高德 Web 服务生成的坐标与折线仅作参考，运行时不需要 Web 服务 Key。
- 折线：`polyline-04/05/07/08/09.ts`，为高德驾车路径近似走向，不是公交轨迹。
- `fixtures/`：离线单测用的响应样本；公开仓库中已把登录令牌、车辆牌照、设备编号替换为演示占位值。

## 6. 前端部署与 API 关系

GitHub Pages 只能托管静态文件。`deploy-pages.yml` 构建时注入：

- `VITE_BASE=/<仓库名>/`（项目站点子路径）
- `VITE_API_BASE`：来自仓库变量 `HSBUS_API_BASE`（必填，否则工作流报错停止，不在源码中写死任何个人部署地址）
- `VITE_AMAP_KEY` / `VITE_AMAP_SECURITY_CODE`：取仓库 Variables，未配置则地图降级

因此 GitHub Pages 页面上的数据请求走外部网关，而前端静态资源由 Pages 提供。若要换后端，只需修改仓库变量 `HSBUS_API_BASE`；完整 7 家自建网关可使用 `apps/worker/scripts/server.ts` 或 `Dockerfile`。
