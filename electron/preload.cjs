const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("fb", {
  stop: () => ipcRenderer.send("stop"),
  onState: (handler) => ipcRenderer.on("state", (_event, payload) => handler(payload)),
});
