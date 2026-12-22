# HSBus 桌面版（单文件 exe）

与网页版完全独立：自己的 Electron 外壳、自己的 web 产物、自己的 Key 配置，不影响 `apps/web` 构建与部署。

## 产物

- `dist/HSBus.exe`：**单文件**，双击即用，无需解压文件夹。
  - 内部结构：C# 启动器（内嵌 `app.7z` + `7za.exe`）→ 首次运行解压 Electron 运行时 → 启动 `HSBus.exe`。
  - 解压目录按顺序自动选第一个可写的（`HSBUS_HOME` 可强制指定）：
    `%LOCALAPPDATA%\HSBus` → `<exe 所在目录>\HSBus-data` → `%TEMP%\HSBus` → `%APPDATA%\HSBus` → `%USERPROFILE%\HSBus`。
  - 首次启动会显示「正在解压运行时文件」，约几秒；之后启动很快。
  - 启动器日志：选中的解压目录下 `launcher.log`（全部失败时在 exe 同级目录）。

## 首次启动 / Key

- 第一次打开会先弹「设置高德地图 Key」，要求填写**高德 JS API Key**和**安全密钥**。
- 点保存后会用这个 Key 向高德发一次真实请求（PlaceSearch）做校验：只有鉴权类错误（INVALID_USER_KEY / INVALID_USER_SCODE / INVALID_USER_DOMAIN / USERKEY_PLAT_NOMATCH 等）才拒绝保存并停留在弹窗；当日配额、限频只提示不拦；通过才写入 `%APPDATA%\HSBus\config.json`。地图预览是顺带的，瓦片慢不会把可用 Key 判成失败。
- 不想现在填可以点「稍后再说」：地图自动降级为站点列表，线路/实时数据照常看。
- 换 Key 有三个可见入口 + 一个快捷键：顶栏「地图 Key」按钮、「关于 / 数据源」页的「设置高德 Key」、地图降级时面板里的按钮，以及 `Ctrl+Shift+K`（都打开同一个窗口）。
- 打包产物里**不含任何 Key**（构建时把 `VITE_AMAP_KEY` 置空并单独构建 web 产物）。

## 构建

```powershell
cd desktop
npm install                      # 或 pnpm install
node pack-single.mjs             # 先跑 build.mjs 生成 app/（server bundle + 无 Key 的 web 产物 + Electron 外壳），再打包 Electron 目录 → dist/app.7z → 编译 dist/HSBus.exe
```

两道「不会跑到旧版」的保障：
- `pack-single.mjs` 默认每次都重新 `build.mjs`，打进 exe 的一定是当前源码（`--skip-build` 才复用现有 `app/`）。
- exe 内嵌 `build.stamp`（= `app.7z` 的 sha256 前 16 位），解压目录是 `%LOCALAPPDATA%\HSBus\runtime-0.1.0-<构建戳>`；包内容一变就换目录、必然重新解压，不会再出现「机器上已有旧 runtime 就直接复用、重打包等于没打」。旧目录会自动清理，但只在没被运行中的实例占用时（先整目录改名，改名失败就跳过）。已填的高德 Key 在 `%APPDATA%\HSBus\config.json`，不受换目录影响。

`pack-single.mjs` 需要：
- `desktop/node_modules/electron`（Electron 运行时）
- `desktop/tools/7za.exe`（已随仓库提供，打进启动器用于首次解压）
- Windows 自带的 .NET Framework 4.x 编译器 `csc.exe`（`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`）

Electron 临时组装目录放在 `%TEMP%\hsbus-pack-<时间戳>`（每次全新名字，用完尽力删除）：`resources/default_app.asar` 会被一个看不见的句柄占用，放在仓库里就会留下删不掉的 231MB 残骸。

## 排障

- 打不开 / 闪退：先看待解压目录（或 exe 同级）的 `launcher.log` 和 `%APPDATA%\HSBus\startup.log`。
  报「访问被拒绝」时启动器会自动换目录；全部失败会在弹窗里列出每个目录的失败原因。
- 未签名 exe 首次运行可能被 SmartScreen 拦：更多信息 → 仍要运行。
- 地图空白：`Ctrl+Shift+K` 重填 Key，确认安全密钥和 Key 配套。
- 启动器支持调试参数：`--extract-only`（只解压后退出）、`HSBUS_NO_GUI=1`（不显示进度窗）、
  `HSBUS_HOME=<dir>`（改解压根目录）。
