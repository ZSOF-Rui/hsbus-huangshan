# 部署指南

## 1. GitHub Pages + GitHub Actions

仓库内已包含两个工作流：

- `.github/workflows/ci.yml`：push / PR 时运行 `pnpm typecheck`、`pnpm test`（182 tests）、`pnpm build:web`。
- `.github/workflows/deploy-pages.yml`：push 到 `main` 或手动触发，重新跑验证后构建前端并发布到 GitHub Pages。

### 启用步骤

1. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**（工作流里的 `actions/configure-pages` 也会尝试配置）。
2. 仓库 **Settings → Secrets and variables → Actions → Variables**（可选）：

| Variable | 说明 |
|---|---|
| `HSBUS_API_BASE` | **必填**：API 网关根地址（如 `https://your-api.example.com`，或既有部署的 API 根地址）；未设置时 Pages 构建会失败并提示 |
| `VITE_AMAP_KEY` | 高德 Web端(JS API) Key；不设置则地图降级为列表 |
| `VITE_AMAP_SECURITY_CODE` | 与上面对应的安全密钥 |

3. 推送到 `main`，Actions 运行 `Deploy GitHub Pages`。站点地址为 `https://<owner>.github.io/<repo>/`。

### 说明

- 前端用 hash 路由，Pages 子路径部署经 `VITE_BASE=/<repo>/` 注入后可直接访问。
- Pages 仅托管静态前端；实时数据由 `VITE_API_BASE` 指向的公网网关提供（需允许 Pages 域名跨域，默认网关返回 `access-control-allow-origin: *`）。
- 如果自己的 API 网关域名不同，构建时 `WEB_ORIGIN=<你的 Pages 地址>` 或留 `*`（不鼓励对公网开放任意来源时）。

## 2. 本地开发

```powershell
pnpm install
pnpm dev:api        # http://127.0.0.1:8787
pnpm dev:web        # http://localhost:5173（代理 /api → 8787）
```

## 3. Node 生产服务器（推荐：完整 7 家）

```powershell
pnpm install
pnpm build:web
$env:PORT="8080"; pnpm start   # node apps/worker/scripts/server.ts
```

环境变量：`PORT`、`HOST`、`STATIC_DIR`、`WEB_ORIGIN`、`DISABLED_COMPANIES`、`HSBUS_HTTP_PROXY`。
若需直连 01 源站，通过运行环境设置 `HSBUS_01_LOGIN_USER` 与 `HSBUS_01_LOGIN_PASSWORD`（公开仓库不含源站登录凭据）。

### Docker

```bash
docker build -t hsbus .
docker run -d -p 8080:8080 --name hsbus hsbus
```

容器内一个进程同时提供静态前端与 `/api`。需要访问源站的非标准端口（04:8048、07:280、08:50006）时用 Node/Docker，而不是 Workers。

## 4. Cloudflare Workers / Pages（限制）

`apps/worker/wrangler.toml` 已给出 Worker 配置。Workers 的 `fetch` 只支持标准端口（80/443），04/07/08 不能直连：

```bash
cd apps/worker
pnpm exec wrangler deploy
# 或部署时设置 DISABLED_COMPANIES=04,07,08
```

这样只能覆盖 01/02/05；其余源会按 `DISABLED_COMPANIES` 的说明展示不可用，而不是伪造数据。

## 5. 桌面版（可选）

需要 Windows、Node 依赖（`desktop/node_modules/electron`）以及 .NET Framework 4.x `csc.exe`：

```powershell
cd desktop
npm install
node pack-single.mjs
```

产物：`dist/HSBus.exe`。首次启动弹窗要求填写用户自己的高德 JS API Key + 安全密钥，校验通过后保存到 `%APPDATA%\HSBus\config.json`；打包产物不含任何 Key。更换 Key：主界面 `Ctrl+Shift+K`。

## 6. 数据管线（可选，本地运行）

```powershell
node scripts\dump-stations.ts --company=04
$env:AMAP_WEB_KEY="<你申请的高德 Web 服务 Key>"
node scripts\build-data-from-dump.ts --company=04
node scripts\fill-line-ends.ts --company=04
node scripts\build-polylines.ts --company=04
node scripts\geocode-stations.ts        # 05 专用
```

生成文件位于 `packages/core/src/providers/data/`，是构建产物，不要手改。`AMAP_WEB_KEY` 只放环境变量，不提交。

## 7. 发布前检查

```powershell
pnpm typecheck
pnpm test
pnpm build:web
node scripts\probe-live.ts
```

部署后验证：

```bash
curl "https://<你的网关>/api/health"
curl "https://<你的网关>/api/lines?company=02"
```

GitHub Pages 页面打开后，浏览器 Network 中 `/api/*` 请求应指向 `VITE_API_BASE`。
