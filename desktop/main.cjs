/**
 * Electron 主进程（CommonJS）：
 * - 桌面版不内置任何 Key：首启弹出「设置高德 Key」，可以跳过（列表模式照常可用）
 * - 跳过之后仍有入口：顶栏「地图 Key」/关于页按钮/Ctrl+Shift+K → hsbus:open-key-window
 * - 内置 Node 网关只启动一次（startServerOnce 幂等）；换 Key 靠重建主窗口注入新的 additionalArguments
 * 网页版与桌面版完全独立：桌面构建时 VITE_AMAP_KEY 置空，只在运行时从本机 config.json 注入。
 */
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const { readFileSync, writeFileSync, mkdirSync, appendFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { dirname, join } = require("node:path");

const APP_DIR = app.isPackaged ? join(process.resourcesPath, "app") : __dirname;
const CONFIG_PATH = join(app.getPath("userData"), "config.json");
const LOG_PATH = join(app.getPath("userData"), "startup.log");

let serverProcess = null;
/** 网关只应启动一次；失败后置空以便重试 */
let serverStart = null;
let webOrigin = "";
let mainWindow = null;
let keyWindow = null;
/** 换 Key 时先建新窗再销毁旧窗，避免瞬时「所有窗口已关」把应用干掉 */
let replacingWindow = false;
/** 首启弹窗是否已经做出决定（保存/跳过/直接被关掉），避免 closed 回调重复开主窗 */
let firstRunDecided = false;
/** 当前弹出的 Key 窗口是不是首启弹窗 */
let keyWindowIsFirst = false;

/** 启动日志：用户机子上打不开时，让用户把 startup.log 发回来即可定位 */
function log(...parts) {
  try {
    mkdirSync(dirname(LOG_PATH), { recursive: true });
    appendFileSync(LOG_PATH, `${new Date().toISOString()} ${parts.join(" ")}\n`, "utf8");
  } catch {
    /* ignore */
  }
}

process.on("uncaughtException", (error) => {
  log("uncaughtException", error && error.stack ? error.stack : String(error));
});
process.on("unhandledRejection", (reason) => {
  log("unhandledRejection", reason && reason.stack ? reason.stack : String(reason));
});

function readConfig() {
  try {
    const raw = readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      amapKey: typeof parsed.amapKey === "string" ? parsed.amapKey.trim() : "",
      amapSecurityCode: typeof parsed.amapSecurityCode === "string" ? parsed.amapSecurityCode.trim() : "",
    };
  } catch {
    return { amapKey: "", amapSecurityCode: "" };
  }
}

function writeConfig(config) {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function waitForServer(url, timeoutMs = 25000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (response.ok) return resolve();
      } catch {
        /* retry */
      }
      if (Date.now() - started > timeoutMs) return reject(new Error("内置服务启动超时：" + url));
      setTimeout(tick, 400);
    };
    tick();
  });
}

function encodeArg(value) {
  return Buffer.from(value, "utf8").toString("base64");
}

/** 幂等启动内置网关，返回 http://127.0.0.1:<port> */
function startServerOnce() {
  if (serverStart) return serverStart;
  serverStart = (async () => {
    log("startServerOnce: begin");
    const port = await freePort();
    const serverEntry = join(APP_DIR, "server.mjs");
    const webDir = join(APP_DIR, "web");
    log("startServerOnce: port", String(port), "static", webDir);
    serverProcess = spawn(process.execPath, [serverEntry], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        PORT: String(port),
        HOST: "127.0.0.1",
        STATIC_DIR: webDir,
        WEB_ORIGIN: "http://127.0.0.1:" + port,
      },
      stdio: "inherit",
      windowsHide: true,
    });
    serverProcess.on("error", (error) => {
      log("server spawn error", error instanceof Error ? error.stack || error.message : String(error));
    });
    serverProcess.on("exit", (code) => {
      log("server exit code", String(code));
      serverStart = null;
      serverProcess = null;
      if (code !== null && code !== 0 && mainWindow) {
        dialog.showErrorBox("内置服务已退出", "本地网关退出码：" + code);
      }
    });
    const origin = "http://127.0.0.1:" + port;
    await waitForServer(origin + "/api/health");
    webOrigin = origin;
    log("startServerOnce: healthy", origin);
    return origin;
  })().catch((error) => {
    serverStart = null;
    throw error;
  });
  return serverStart;
}

async function showStartupError(error) {
  log("startup error", error instanceof Error ? error.stack || error.message : String(error));
  dialog.showErrorBox("启动失败", error instanceof Error ? error.message : String(error));
  app.quit();
}

/** 创建主窗口；已存在则先建新再销毁旧的，以便换 Key 后重新注入 additionalArguments */
async function openMainWindow(config) {
  try {
    await startServerOnce();
  } catch (error) {
    await showStartupError(error);
    return;
  }
  const previous = mainWindow;
  if (previous && !previous.isDestroyed()) replacingWindow = true;
  const created = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "黄山公交聚合查询",
    icon: join(APP_DIR, "icon.ico"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(APP_DIR, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [
        "--hsbus-amap-key=" + encodeArg(config.amapKey),
        "--hsbus-amap-code=" + encodeArg(config.amapSecurityCode),
      ],
    },
  });
  mainWindow = created;
  mainWindow.removeMenu();
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    log("did-fail-load", String(code), description, url);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    log("render-process-gone", JSON.stringify(details));
  });
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.control && input.shift && String(input.key).toLowerCase() === "k") {
      event.preventDefault();
      openKeyWindow(readConfig(), false);
    }
  });
  const self = mainWindow;
  self.on("closed", () => {
    if (mainWindow === self) mainWindow = null;
  });
  try {
    await mainWindow.loadURL(webOrigin + "/#/");
    firstRunDecided = true;
    log("main window loaded", webOrigin, "key", config.amapKey ? "configured" : "empty");
  } catch (error) {
    // 加载失败不弹走用户：主进程继续存活，startup.log 里留下记录
    log("main window load error", error instanceof Error ? error.message : String(error));
  } finally {
    if (previous && !previous.isDestroyed()) previous.destroy();
    replacingWindow = false;
  }
}

/**
 * @param initial 预填的 key/安全密钥
 * @param first 首启（显示「稍后再说」并可跳过）还是从主界面主动打开（显示「取消」）
 */
function openKeyWindow(initial, first) {
  if (keyWindow && !keyWindow.isDestroyed()) {
    keyWindow.focus();
    return;
  }
  log("openKeyWindow first=", String(first));
  keyWindow = new BrowserWindow({
    width: 560,
    height: 700,
    resizable: false,
    title: "设置高德地图 Key",
    icon: join(APP_DIR, "icon.ico"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(APP_DIR, "key-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  keyWindow.removeMenu();
  keyWindow.webContents.on("did-fail-load", (_event, code, description) => {
    log("key-form did-fail-load", String(code), description);
  });
  keyWindow.loadFile(join(APP_DIR, "key-form.html"), {
    query: { key: initial.amapKey || "", code: initial.amapSecurityCode || "", first: first ? "1" : "0" },
  });
  keyWindowIsFirst = first;
  keyWindow.on("closed", () => {
    keyWindow = null;
    // 首启直接把弹窗关掉（没保存也没点跳过）：不能让应用凭空消失，按跳过处理
    if (keyWindowIsFirst && !firstRunDecided) {
      firstRunDecided = true;
      void openMainWindow({ amapKey: "", amapSecurityCode: "" });
    }
    keyWindowIsFirst = false;
  });
}

/** 用户已通过「保存/跳过」明确表态：closed 回调不再按跳过处理 */
function markKeyWindowResolved() {
  firstRunDecided = true;
  keyWindowIsFirst = false;
}

function destroyKeyWindow() {
  if (keyWindow && !keyWindow.isDestroyed()) keyWindow.destroy();
  keyWindow = null;
}

/** 先开主窗口、再关弹窗：避免瞬时「所有窗口已关闭」直接退出应用 */
ipcMain.handle("hsbus:save-key", async (_event, payload) => {
  const key = typeof payload?.key === "string" ? payload.key.trim() : "";
  const code = typeof payload?.code === "string" ? payload.code.trim() : "";
  if (key === "") return { ok: false, error: "Key 不能为空" };
  writeConfig({ amapKey: key, amapSecurityCode: code });
  markKeyWindowResolved();
  await openMainWindow({ amapKey: key, amapSecurityCode: code });
  destroyKeyWindow();
  return { ok: true };
});

ipcMain.handle("hsbus:skip-key", async () => {
  markKeyWindowResolved();
  // 首启「稍后再说」要开主窗；从主界面点「取消」只是关弹窗，不该把主窗重建一遍
  if (!mainWindow || mainWindow.isDestroyed()) await openMainWindow(readConfig());
  destroyKeyWindow();
  return { ok: true };
});

ipcMain.handle("hsbus:open-key-window", () => {
  openKeyWindow(readConfig(), false);
  return { ok: true };
});

app.setAppUserModelId("com.hsbus.desktop");
app.whenReady()
  .then(() => {
    log("app ready; packaged=", String(app.isPackaged), "resources=", process.resourcesPath);
    const config = readConfig();
    if (config.amapKey) {
      void openMainWindow(config);
      return;
    }
    log("no amap key -> first-run key window");
    openKeyWindow(config, true);
  })
  .catch((error) => {
    void showStartupError(error);
  });

app.on("window-all-closed", () => {
  if (replacingWindow) return;
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      /* ignore */
    }
  }
  app.quit();
});

app.on("before-quit", () => {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      /* ignore */
    }
  }
});
