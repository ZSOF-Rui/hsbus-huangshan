import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 本地开发：`vite` 起 5173，/api 反代到 8787 的 node 版网关（apps/worker/scripts/dev-server.ts），
 * 避免 CORS，也让前端不需要知道网关地址。
 *
 * 部署相关的两个环境变量（部署教程见仓库根 `set-1.md`）：
 * - `VITE_BASE`：静态站的子路径。GitHub Pages 项目站要设成 `/仓库名/`，根域名/Cloudflare/Vercel 留空即可。
 *   前端用的是 hash 路由（#/line/...），所以即使 base 变了，深链接也不会 404。
 * - `VITE_API_BASE`：Worker 网关地址（构建时注入，见 apps/web/src/api.ts）。
 */
export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.DEV_API_TARGET ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  // 本地「生产模式」预览：`vite preview` 也代理 /api，验证构建产物时不用另配 CORS
  preview: {
    port: 4173,
    proxy: {
      "/api": {
        target: process.env.DEV_API_TARGET ?? "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});

