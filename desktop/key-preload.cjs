const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hsbusKey", {
  async save(key, code) {
    return ipcRenderer.invoke("hsbus:save-key", { key, code });
  },
  async skip() {
    return ipcRenderer.invoke("hsbus:skip-key");
  },
});
