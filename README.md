# HSBus · 黄山公交聚合查询

黄山市公交实时查询聚合站：用一套统一 API 聚合 **7 家公网可达**的公交实时数据源（全市 9 家，另 2 家源站平台不可达），并通过 React + 高德地图展示线路、车辆与站点。
![Uploading image.png…]()

> 个人学习/研究项目，非官方站点。只读公开查询接口，带缓存与限频，不伪造数据。

## 特性

- **7 家实时源**：01 黄山公交、02 徽安行、04 歙县杭徽、05 休宁、07 祁门、08 城际公交、09 黄山区（03/06 如实显示不可用原因）
- **统一 API 网关**：8 个 GET 接口，统一 `{ ok, data | error, meta }` 信封，Node 与 Cloudflare Workers 同构
- **Web 前端**：线路总览、实时车辆看板、线路详情（方向切换 / 地图走向 / 站点 / 到站）、站点查询、关于
- **高德地图**：站点、折线、车辆 Marker 与信息窗；没有配置 Key 时自动降级为列表模式
- **桌面版源码**：Electron 单文件启动器；首次启动要求用户填写自己的高德 JS API Key，打包产物不内置任何 Key
- **离线数据**：站点坐标与近似线路走向保存在 `packages/core/src/providers/data/`，运行时零地图 Web 服务调用
- **测试**：182 个单元/契约测试（Node 原生 test runner），无需外网即可运行

## 快速开始

要求：Node.js ≥ 22.6（建议 24）、pnpm 11。

```powershell
pnpm install

# 开发：两个终端
pnpm dev:api        # API 网关 http://127.0.0.1:8787
pnpm dev:web        # 前端 http://localhost:5173（/api 反代到 8787）

# 生产：前端静态站 + API 同进程
pnpm build:web
$env:PORT="8080"; pnpm start   # http://127.0.0.1:8080
```

一键本地启动（Windows）：`powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1`。

### 环境变量

| 变量 | 说明 | 默认 |
|---|---|---|
| `PORT` / `HOST` | Node 服务器监听 | `8080` / `0.0.0.0` |
| `STATIC_DIR` | 静态站目录 | `apps/web/dist` |
| `WEB_ORIGIN` | 跨域前端来源（同源部署留空） | 空 |
| `DISABLED_COMPANIES` | 禁用的源（如 Workers 上用 `04,07,08`） | 空 |
| `HSBUS_HTTP_PROXY` | 07 祁门本机 DNS 异常时的 HTTP 代理 | 空 |
| `VITE_API_BASE` | 前端 API 根地址（留空为同源 `/api`） | 空 |
| `VITE_AMAP_KEY` / `VITE_AMAP_SECURITY_CODE` | 高德 JS API Key + 安全密钥（构建期注入） | 空（地图降级） |
| `AMAP_WEB_KEY` | 数据脚本用高德 Web 服务 Key（仅本地脚本） | 空 |
| `HSBUS_01_LOGIN_USER` / `HSBUS_01_LOGIN_PASSWORD` | 01 源站登录配置（仅自托管如需直连 01 时通过运行环境注入） | 空（占位，不用于真实登录） |

> 密钥不进入仓库：高德 JS Key 与 01 登录配置都通过环境变量 / CI Variables 注入。公开仓库的测试用的 fixture 中，登录令牌、车辆牌照与设备编号已替换为演示占位值。

## 目录结构

```
apps/
  web/        React 18 + Vite 6 + 高德 JS API 2.0
  worker/     fetch-handler 网关 + Node 生产服务器（server.ts）
packages/core/ 零依赖适配器内核：类型 / 缓存 / 坐标 / 7 家源适配器 / 离线数据
desktop/       Electron 桌面版源码 + 单文件打包脚本（可选）
scripts/       源站探针与离线数据管线
fixtures/      抓包样本（已脱敏，供离线单测）
docs/          架构、部署、数据源、安全说明
.github/workflows/  CI 与 GitHub Pages 部署
```

## 验证

```powershell
pnpm typecheck
pnpm test
pnpm build:web
node scripts\probe-live.ts
```

- 单元/契约测试：**182 / 182**（core、worker、web）
- 探针：7 家 live（深夜 0 车属正常；07 个别网络环境可加 `--proxy`）
- 深度健康检查：`curl "http://127.0.0.1:8787/api/health?deep=1"`

## 部署形态

| 形态 | 说明 |
|---|---|
| **GitHub Pages（前端）** | `.github/workflows/deploy-pages.yml` 自动构建并发布；API 通过仓库变量 `HSBUS_API_BASE`（必填）注入 `VITE_API_BASE`，指向一个公网网关 |
| **Node 服务器（完整 7 家）** | `pnpm build:web; PORT=8080 pnpm start`，或用 `Dockerfile`；支持任意端口出站 |
| **Cloudflare Workers** | 仅标准端口源（01/02/05）；部署时设 `DISABLED_COMPANIES=04,07,08`，其余源显示原因 |
| **桌面版** | `cd desktop; node pack-single.mjs` → `dist/HSBus.exe`（需要 Windows + Electron 依赖 + .NET Framework 编译器；单文件启动器不含 Key） |

详细步骤见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 架构、数据流、模块职责、8 个 API 接口
- [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md) — 9 家源站地址、鉴权、字段、坐标系、已知坑（2026-11-06 汇总）
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — GitHub Pages / GitHub Actions / Node / Docker / Workers / 桌面版
- [docs/SECURITY.md](docs/SECURITY.md) — 数据脱敏规则、三轮安全审查记录、密钥与隐私说明

## 已知限制

- 04 歙县杭徽有 15 条线路源站站点页返回 0 站，起终点显示「未知」是如实反映，不编造站序。
- 05 休宁与 09 黄山区是站点级数据，不合成车辆 GPS；09 用站点到站状态 `model` 0/1。
- 04/07/08 使用非标准端口，Cloudflare Workers 的 `fetch` 仅支持 80/443，完整 7 家须用 Node 服务器。
- 线路折线来自高德驾车规划，是近似走向，不是真实公交轨迹。
- 部分源站（03/06）平台把接口 302 到内网地址，公网不可达，界面只展示原因。
- 地图需要自己的高德 JS API Key；未配置时列表功能正常，仅地图降级。

## 许可与合规

本项目仅用于个人学习/研究，不商用、不转售数据。数据版权归各公交公司所有；若源站明确拒绝接入，应停止接入并如实展示不可用原因。
