# HSBus 黄山公交实时查询项目说明

## 一、项目概述

HSBus 是一个面向黄山市公共交通信息的只读查询站点。当前系统接入七家可从公网访问的数据源，分别为 01 黄山公交、02 徽安行、04 歙县杭徽、05 休宁、07 祁门、08 城际公交及 09 黄山区。03 歙县城市与 06 黟县的接口当前跳转至内网地址，公网无法访问，系统在页面中明确展示不可用原因。

系统由三部分组成：前端基于 React 18 与 Vite 构建，地图服务使用高德 JavaScript API 2.0；后端提供统一的 HTTP 接口层，可在 Node.js 与 Cloudflare Workers 环境中运行；数据适配层位于 `packages/core`，负责各数据源的请求、解析与字段统一。

前端提供以下页面：首页（`#/`）为线路总览，实时车辆页面位于 `#/live`，站点查询页面位于 `#/station/...`。线路详情页展示上行与下行方向、站点列表及地图信息。

本项目仅用于个人学习与研究，并非官方查询渠道。线路、站点与实时运营数据均来源于各公交公司的公开查询接口。

## 二、运行环境与本地启动

运行环境要求 Node.js 22.6 或更高版本，推荐使用 Node.js 24；包管理器要求 pnpm 11。

```powershell
pnpm install

# 开发模式：分别启动 API 与前端
pnpm dev:api   # http://127.0.0.1:8787
pnpm dev:web   # http://localhost:5173，/api 请求转发至 8787

# 生产模式：构建后由单一进程提供服务
pnpm build:web
$env:PORT="8080"; pnpm start
```

Windows 环境亦可运行 `scripts\local-start.ps1` 完成本地启动。代码修改完成后，应执行以下检查：

```powershell
pnpm typecheck
pnpm test
pnpm build:web
node scripts\probe-live.ts
```

## 三、配置说明

服务端环境变量包括：`PORT`（默认 8080）、`HOST`（默认 0.0.0.0）、`STATIC_DIR`、`WEB_ORIGIN`、`DISABLED_COMPANIES` 及 `HSBUS_HTTP_PROXY`。

前端构建时读取 `VITE_API_BASE`、`VITE_AMAP_KEY` 与 `VITE_AMAP_SECURITY_CODE`。未配置高德 Key 时，地图区域不加载，列表与查询功能仍可正常使用。数据脚本使用 `AMAP_WEB_KEY`，该变量仅通过本地环境变量配置。

01 黄山公交的登录凭据不存放于仓库中。自行部署并直连 01 数据源时，需设置 `HSBUS_01_LOGIN_USER` 与 `HSBUS_01_LOGIN_PASSWORD`，否则该数据源登录将失败。测试样本中的登录令牌、车牌号及设备编号均已替换为占位值。

## 四、目录结构与接口

`packages/core` 包含数据源适配器、统一数据模型、缓存及离线坐标数据；`apps/worker` 包含网关、路由与 Node.js 服务器；`apps/web` 为前端页面；`desktop` 为 Electron 桌面版及打包脚本；`scripts` 包含数据探针与坐标、折线生成脚本。

网关提供八个 GET 接口：`/api/health`、`/api/companies`、`/api/lines`、`/api/line`、`/api/realtime`、`/api/live`、`/api/station` 及 `/api/search`。接口参数与返回结构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，数据源地址及注意事项见 [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md)。

## 五、部署说明

仓库包含两个 GitHub Actions 工作流：`ci.yml` 在推送及拉取请求时执行类型检查、测试与前端构建；`deploy-pages.yml` 在 `main` 分支推送后执行验证、构建并部署至 GitHub Pages。

GitHub Pages 仅承载静态前端资源，数据请求通过仓库变量 `HSBUS_API_BASE` 指定的公网网关完成。未设置该变量时，Pages 构建将终止。地图配置由仓库变量 `VITE_AMAP_KEY` 与 `VITE_AMAP_SECURITY_CODE` 提供。完整步骤见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

若需接入全部七家数据源，应采用 Node.js 服务器或 Docker 部署完整服务。Cloudflare Workers 的 fetch 仅支持 80 与 443 端口，无法直接访问 04（8048）、07（280）及 08（50006）。在 Workers 环境部署时，应设置 `DISABLED_COMPANIES=04,07,08`，仅保留 01、02 与 05。

桌面版适用于 Windows 环境，需具备 Electron 依赖及 .NET Framework 4.x 的 `csc.exe`。在 `desktop` 目录执行 `node pack-single.mjs` 生成安装包。首次启动时，程序要求用户填写本人申请的高德 JavaScript API Key 与安全密钥；打包产物不包含任何预置密钥。

## 六、已知限制

04 数据源有 15 条线路的站点页返回 0 站，起终点仅显示为「未知」。05 休宁不提供车辆 GPS 数据，页面展示的车辆信息由站点数据生成。09 黄山区仅提供站点级到站状态，系统不生成车辆位置。线路折线依据高德驾车路线生成，属于近似走向，不代表公交车实际行驶轨迹。03 与 06 两家数据源当前不可用。未配置高德地图 Key 时，地图区域不显示。

## 七、许可证

本项目代码采用 MIT 许可证，具体条款见 [LICENSE](LICENSE)。公交线路、站点及实时数据版权归各公交公司所有，不属于本许可证授权范围。`desktop/tools/7za.exe` 为 7-Zip 命令行组件，遵循 LGPL 许可证，详见 `desktop/tools/README.md`。
