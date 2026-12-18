import { contextBridge, ipcRenderer } from "electron";
import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { IpcResult } from "../shared/ipc.js";
import type {
  DesktopSettings,
  WorkspaceSnapshot,
} from "../shared/workspace.js";

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const response = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>;
  if (!response.ok) {
    throw Object.assign(new Error(response.error.message), {
      code: response.error.code,
    });
  }
  return response.value;
}

const tsSignerApi = {
  getAppInfo: (): Promise<AppInfo> => invoke("app:get-info"),
  getSettings: (): Promise<DesktopSettings> => invoke("settings:get"),
  listProfiles: (): Promise<AccountProfile[]> => invoke("accounts:list"),
  createProfile: (name: string): Promise<WorkspaceSnapshot> =>
    invoke("accounts:create", name),
  selectProfile: (name: string): Promise<WorkspaceSnapshot> =>
    invoke("accounts:select", name),
};

contextBridge.exposeInMainWorld("tsSigner", tsSignerApi);
