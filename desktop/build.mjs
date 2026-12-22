/**
 * 桌面版资源构建：把网关 bundle 成 server.mjs，拷贝 web dist 与 Electron 外壳文件到 desktop/app。
 * 不动网页源码/网页构建配置，只消费 apps/web/dist。
 */
import { build } from "esbuild";
import { mkdirSync, rmSync, copyFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repo = join(__dirname, "..");
const appDir = join(__dirname, "app");

rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });

console.log("[build] bundling server (apps/worker/scripts/server.ts -> app/server.mjs)…");
await build({
  entryPoints: [join(repo, "apps/worker/scripts/server.ts")],
  outfile: join(appDir, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: "warning",
});

// 桌面版必须不内置任何 Key：用空 env 重新构建一份独立的 web 产物（不影响网页版 dist）
console.log("[build] building web for desktop (no baked AMap key)…");
const viteBin = join(repo, "apps/web/node_modules/vite/bin/vite.js");
const buildResult = spawnSync(process.execPath, [viteBin, "build", join(repo, "apps/web"), "--outDir", join(appDir, "web"), "--emptyOutDir"], {
  cwd: repo,
  stdio: "inherit",
  env: { ...process.env, VITE_AMAP_KEY: "", VITE_AMAP_SECURITY_CODE: "", VITE_API_BASE: "" },
});
if (buildResult.status !== 0) throw new Error("desktop web build failed: " + buildResult.status);

for (const file of ["main.cjs", "preload.cjs", "key-preload.cjs", "key-form.html"]) {
  copyFileSync(join(__dirname, file), join(appDir, file));
}
copyFileSync(join(repo, "apps/web/src/icon.ico"), join(appDir, "icon.ico"));

const electronPkg = JSON.parse(
  await import("node:fs").then((fs) => fs.readFileSync(join(__dirname, "node_modules/electron/package.json"), "utf8")),
);
writeFileSync(
  join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "hsbus-desktop",
      productName: "HSBus",
      version: electronPkg.version ? "0.1.0" : "0.1.0",
      main: "main.cjs",
      type: "module",
      description: "黄山公交聚合查询桌面版",
    },
    null,
    2,
  ) + "\n",
  "utf8",
);

console.log("[build] done:", appDir);
