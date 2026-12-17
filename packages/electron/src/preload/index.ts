import { contextBridge, ipcRenderer } from "electron";

const tsSignerApi = {
  getAppInfo: () => ipcRenderer.invoke("app:get-info"),
};

contextBridge.exposeInMainWorld("tsSigner", tsSignerApi);
