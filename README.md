# HSBus：黄山公交实时查询

这是一个查黄山公交的聚合页面。现在接了 7 家能从公网访问的数据源：01 黄山公交、02 徽安行、04 歙县杭徽、05 休宁、07 祁门、08 城际公交、09 黄山区。03 歙县城市和 06 黟县的接口目前会跳到内网地址，公网连不上，页面上会直接写出原因。

前端用 React 18 和 Vite，地图用高德 JS API 2.0；后端是一份同时能跑在 Node 和 Cloudflare Workers 上的 fetch handler。首页 `#/` 是线路列表，`#/live` 看在线车辆，`#/station/...` 查站点；点进某条线路，可以看上下行、站点和地图。

这是个人学习项目，不是官方查询渠道。线路、站点和实时数据都来自各公交公司的公开查询接口。

## 本地跑

需要 Node.js 22.6 以上，以及 pnpm 11。

```powershell
pnpm install

# 开发时开两个终端
pnpm dev:api   # http://127.0.0.1:8787
pnpm dev:web   # http://localhost:5173，/api 会转到 8787

# 或者构建后用一个进程跑
pnpm build:web
$env:PORT="8080"; pnpm start
```

Windows 也可以直接运行 `scripts\local-start.ps1`。改完代码后至少要过一遍：

```powershell
pnpm typecheck
pnpm test
pnpm build:web
node scripts\probe-live.ts
```

## 配置

服务端常用变量：`PORT`（默认 8080）、`HOST`（默认 0.0.0.0）、`STATIC_DIR`、`WEB_ORIGIN`、`DISABLED_COMPANIES`、`HSBUS_HTTP_PROXY`。

前端构建时读 `VITE_API_BASE`、`VITE_AMAP_KEY` 和 `VITE_AMAP_SECURITY_CODE`。没有高德 key 时地图不显示，列表和查询还能用。数据脚本另外用 `AMAP_WEB_KEY`，只放在本地环境变量里。

01 黄山公交的登录信息不在仓库里。自己部署并直连 01 时，需要设置 `HSBUS_01_LOGIN_USER` 和 `HSBUS_01_LOGIN_PASSWORD`，否则这条源会登录失败。测试样本里的登录 token、车牌号和设备号换成了占位值。

## 目录

`packages/core` 是适配器、统一数据模型、缓存和离线坐标表；`apps/worker` 是网关、路由和 Node 服务器；`apps/web` 是页面；`desktop` 是 Electron 桌面版和打包脚本；`scripts` 里有探针和坐标/折线生成脚本。

网关有 8 个 GET 接口：`/api/health`、`/api/companies`、`/api/lines`、`/api/line`、`/api/realtime`、`/api/live`、`/api/station`、`/api/search`。参数和返回结构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，各家源站的地址和注意事项见 [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md)。

## 部署

仓库里的 `.github/workflows/ci.yml` 在 push 和 PR 时跑类型检查、182 项测试和前端构建；`deploy-pages.yml` 在推送到 `main` 后重新验证、构建并发布到 GitHub Pages。

GitHub Pages 只能放静态页面，数据请求要靠仓库变量 `HSBUS_API_BASE` 指向一个公网网关；这个变量没设置时 Pages 构建会直接失败。地图 key 也是通过仓库 Variables 注入。详细步骤写在 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

如果要把 7 家都接上，用 Node 服务器或 Docker 跑完整服务。Cloudflare Workers 的 fetch 只支持 80/443，04（8048）、07（280）、08（50006）在 Workers 上连不上，部署时要设 `DISABLED_COMPANIES=04,07,08`，只保留 01、02、05。

桌面版需要 Windows、Electron 依赖和 .NET Framework 4.x 的 `csc.exe`，在 `desktop` 目录执行 `node pack-single.mjs`。首次打开会让用户填自己的高德 JS API Key 和安全密钥，打包产物里没有内置 key。

## 已知问题

04 有 15 条线路的源站站点页返回 0 站，起终点只能显示「未知」。05 休宁没有车辆 GPS，页面上的车是按站点信息拼出来的；09 黄山区只有站点级的到站状态，不合成车辆位置。线路折线是按高德驾车路线生成的近似走向，不是公交车的真实轨迹。

## 许可

代码使用 MIT 许可证，见 [LICENSE](LICENSE)。公交线路、站点和实时数据归各公交公司所有，不在本许可证覆盖范围内。`desktop/tools/7za.exe` 是 7-Zip 的命令行组件，许可见 `desktop/tools/README.md`。
