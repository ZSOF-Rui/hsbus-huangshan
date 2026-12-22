# 生产镜像：一个容器同时提供前端静态站 + /api 网关（任意端口出站，Cloudflare Workers 做不到）
# 构建：docker build -t hsbus .
# 运行：docker run -d -p 8080:8080 --name hsbus hsbus
# 前端构建时如果 API 与页面同源（推荐），VITE_API_BASE 留空即可。

FROM node:24-slim AS build
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11 --activate

# 先只拷依赖清单，最大化利用层缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile

# 再拷源码并构建前端（同时会跑 tsc）
COPY . .
RUN pnpm build:web

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0

# 运行时只需要：Node + 源码（TS 由 Node 直接执行）+ 前端产物
COPY --from=build /app/package.json ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/worker/src ./apps/worker/src
COPY --from=build /app/apps/worker/scripts ./apps/worker/scripts
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/apps/web/dist ./apps/web/dist

# 运行时没有 pnpm 的 node_modules，但 core 是 workspace 包：手动放一份让
# `import "@hsbus/core"` 能解析（core 零第三方依赖，不需要整个 node_modules）
RUN mkdir -p /app/node_modules/@hsbus
COPY --from=build /app/packages/core /app/node_modules/@hsbus/core

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/worker/scripts/server.ts"]
