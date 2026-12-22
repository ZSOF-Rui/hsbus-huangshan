const { contextBridge, ipcRenderer } = require("electron");

// 主进程通过 additionalArguments 传入 base64 的 key/安全密钥，避免写入网页构建产物
function readArg(prefix) {
  const arg = process.argv.find((item) => item.startsWith(prefix));
  if (!arg) return "";
  try {
    return Buffer.from(arg.slice(prefix.length), "base64").toString("utf8");
  } catch {
    return "";
  }
}

contextBridge.exposeInMainWorld("hsbusDesktop", {
  getAmapKey() {
    return {
      key: readArg("--hsbus-amap-key="),
      securityCode: readArg("--hsbus-amap-code="),
    };
  },
  /** 打开「设置高德 Key」窗口：主界面上的可见入口，首次跳过之后也能用 */
  openKeySettings() {
    ipcRenderer.invoke("hsbus:open-key-window");
  },
});
