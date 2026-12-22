/**
 * 打单文件 exe：临时目录里的 Electron 便携目录
 *   -> dist/app.7z（LZMA2 最高压缩）
 *   -> dist/HSBus.exe（C# 启动器内嵌 app.7z + 7za + build.stamp，首次运行解压到 %LOCALAPPDATA%\HSBus\runtime-<版本>-<构建戳>）
 * 构建戳 = app.7z 的 sha256 前 16 位，写进 launcher/build.stamp 并作为内嵌资源。
 * 没有它的话，启动器只按版本号认目录，机器上已有的 runtime-0.1.0 会被直接复用——
 * 重新打包等于没打，用户永远跑到旧代码（曾经就是这样把「卡片/气泡不同步」的修复吞掉的）。
 * 全部离线：直接使用 desktop/node_modules 里的 Electron 运行时和 7za，不依赖 @electron/packager 下载。
 * 用法：node pack-single.mjs            （会先跑 build.mjs，打进 exe 的一定是当前源码）
 *       node pack-single.mjs --skip-build   （只重打壳子，复用现有 desktop/app）
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repo = join(__dirname, "..");
const dist = join(repo, "dist");
const csc = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
// 7za 已随仓库放在 desktop/tools（不再依赖 electron-builder 的 7zip-bin）
const sevenZip = join(__dirname, "tools", "7za.exe");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.status}`);
}

function sizeMB(file) {
  return Math.round((statSync(file).size / 1024 / 1024) * 10) / 10;
}

/** ICO 目录里挑最大的一帧 PNG 原样切出来（.NET 的 Icon 只能给 32×32，启动画面要放大就得拿原图） */
function extractLargestPngFrame(icoPath, target) {
  let buf;
  try {
    buf = readFileSync(icoPath);
  } catch {
    return null;
  }
  if (buf.length < 22 || buf.readUInt16LE(2) !== 1) return null;
  const count = buf.readUInt16LE(4);
  let best = null;
  for (let i = 0; i < count; i++) {
    const entry = 6 + 16 * i;
    // 目录里的 0 是 256 的约定写法
    const width = buf[entry] === 0 ? 256 : buf[entry];
    const height = buf[entry + 1] === 0 ? 256 : buf[entry + 1];
    const offset = buf.readUInt32LE(entry + 12);
    const size = buf.readUInt32LE(entry + 8);
    if (offset + size > buf.length) continue;
    if (buf.readUInt32LE(offset) !== 0x474e5089) continue; // PNG 签名 \x89PNG
    if (!best || width * height > best.width * best.height) best = { width, height, offset, size };
  }
  if (!best) return null;
  writeFileSync(target, buf.subarray(best.offset, best.offset + best.size));
  return best;
}

// 默认每次都先跑 build.mjs：只在 desktop/app 缺失时才构建的话，改了前端却单独跑 pack-single，
// 会把上一次的 desktop/app 原样打进 exe（内容变了、戳也变了，但代码还是旧的），
// 用户机器上就又变成「重打包等于没打」。确实想只重打壳子时显式加 --skip-build。
if (process.argv.includes("--skip-build")) {
  if (!existsSync(join(__dirname, "app", "server.mjs"))) {
    throw new Error("--skip-build 但 desktop/app 还没构建过");
  }
  console.log("[single] --skip-build：复用现有 desktop/app");
} else {
  console.log("[single] building desktop/app ...");
  run(process.execPath, [join(__dirname, "build.mjs")], { cwd: __dirname });
}

const electronVersion = JSON.parse(readFileSync(join(__dirname, "node_modules/electron/package.json"), "utf8")).version;

// 1) 组装 Electron 便携目录（等价于 packager 的 win32-x64 输出）
// 工作目录放系统临时目录并且每次用全新名字：default_app.asar 会被看不见的句柄占住，
// 固定名字删不掉还会留下 231MB 残骸；放仓库里等于每打一次包就多一堆删不掉的垃圾。
const TMP_PREFIX = "hsbus-pack-";
const tmp = tmpdir();
for (const name of readdirSync(tmp)) {
  if (!name.startsWith(TMP_PREFIX)) continue;
  try {
    rmSync(join(tmp, name), { recursive: true, force: true });
  } catch {
    console.log(`[single] 上一轮的 ${name} 仍被占用，跳过（在临时目录，不影响仓库）`);
  }
}
const workRoot = join(tmp, `${TMP_PREFIX}${Date.now()}`);
mkdirSync(workRoot, { recursive: true });
const out = join(workRoot, "HSBus-win32-x64");
cpSync(join(__dirname, "node_modules/electron/dist"), out, { recursive: true });
renameSync(join(out, "electron.exe"), join(out, "HSBus.exe"));
cpSync(join(__dirname, "app"), join(out, "resources", "app"), { recursive: true });
console.log("[single] packaged dir:", out, "electron", electronVersion);

// 2) 只保留中英文语言包，减小体积
const locales = join(out, "locales");
for (const file of readdirSync(locales)) {
  if (file !== "zh-CN.pak" && file !== "en-US.pak") rmSync(join(locales, file), { force: true });
}

// 3) LZMA2 最高压缩
mkdirSync(dist, { recursive: true });
const archive = join(dist, "app.7z");
rmSync(archive, { force: true });
console.log("[single] compressing app -> app.7z (LZMA2, a few minutes)...");
run(sevenZip, ["a", "-t7z", "-mx=9", "-m0=lzma2", "-md=64m", "-ms=on", archive, "*"], { cwd: out });
console.log("[single] app.7z:", sizeMB(archive), "MB");

// 4) 构建戳：内嵌包内容变了就必须换解压目录
const stamp = createHash("sha256").update(readFileSync(archive)).digest("hex").slice(0, 16);
const stampFile = join(__dirname, "launcher", "build.stamp");
writeFileSync(stampFile, stamp, "utf8");
console.log("[single] build stamp:", stamp);

// 5) 启动画面的 logo：从 icon.ico 里切出最大的 PNG 帧（本项目是 256×256）内嵌成资源。
//    切不到 PNG 帧就跳过，启动器自己会退回 exe 图标（32×32 放大会糊，但有总比没有强）。
const logoFile = join(__dirname, "launcher", "logo.png");
rmSync(logoFile, { force: true });
const logo = extractLargestPngFrame(join(repo, "apps", "web", "src", "icon.ico"), logoFile);
console.log(logo ? `[single] splash logo: ${logo.width}x${logo.height} PNG` : "[single] splash logo: icon.ico 里没有 PNG 帧，启动画面用 exe 图标");

// 6) 编译 C# 启动器并内嵌资源
const exe = join(dist, "HSBus.exe");
rmSync(exe, { force: true });
const compilerArgs = [
  "/nologo",
  "/target:winexe",
  "/codepage:65001",
  "/utf8output",
  `/out:${exe}`,
  `/win32icon:${join(repo, "apps/web/src/icon.ico")}`,
  `/resource:${archive},app.7z`,
  `/resource:${sevenZip},7za.exe`,
  `/resource:${stampFile},build.stamp`,
  "/r:System.dll",
  "/r:System.Drawing.dll",
  "/r:System.Windows.Forms.dll",
  join(__dirname, "launcher", "Program.cs"),
];
if (logo) compilerArgs.splice(compilerArgs.length - 1, 0, `/resource:${logoFile},logo.png`);
run(csc, compilerArgs);
console.log("[single] done:", exe, sizeMB(exe), "MB");

// 6) 工作目录只是中间产物：能删就删，删不掉（句柄占用）留在临时目录，交给系统清理
try {
  rmSync(workRoot, { recursive: true, force: true });
  console.log("[single] 临时工作目录已清理");
} catch {
  console.log(`[single] ${workRoot} 仍被占用，跳过（不影响产物，在系统临时目录）`);
}
