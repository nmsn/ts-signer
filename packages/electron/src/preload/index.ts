import { contextBridge, ipcRenderer } from "electron";
import type { AccountProfile, ChatRunStatus } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { AppIcon } from "../shared/app-icon.js";
import type { IpcResult } from "../shared/ipc.js";
import type {
  DesktopSettings,
  WorkspaceSnapshot,
  AuthEvent,
  AuthPromptInput,
  TelegramCredentialsInput,
  AppCredentialsStatus,
  VersionedConfig,
  ConfigUpdateInput,
  DialogPageInput,
  DialogPageResult,
  RuntimeSnapshot,
  SequencedRuntimeEvent,
  HistoryFilterInput,
  HistoryPageResult,
  HistoryRunResult,
  DailyStatsInput,
  DailyStatsResult,
} from "../shared/workspace.js";

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const response = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>;
  if (!response.ok) {
    const error = new Error(`[${response.error.code}] ${response.error.message}`);
    error.name = response.error.code;
    Object.defineProperty(error, "code", {
      value: response.error.code,
      enumerable: true,
      configurable: true,
    });
    throw error;
  }
  return response.value;
}

const tsSignerApi = {
  getAppInfo: (): Promise<AppInfo> => invoke("app:get-info"),
  getSettings: (): Promise<DesktopSettings> => invoke("settings:get"),
  setAppIcon: (appIcon: AppIcon): Promise<void> => invoke("settings:set-app-icon", appIcon),
  selectWorkdir: (): Promise<WorkspaceSnapshot> => invoke("settings:select-workdir"),
  listProfiles: (): Promise<AccountProfile[]> => invoke("accounts:list"),
  createProfile: (name: string): Promise<WorkspaceSnapshot> =>
    invoke("accounts:create", name),
  selectProfile: (name: string): Promise<WorkspaceSnapshot> =>
    invoke("accounts:select", name),
  logoutProfile: (): Promise<{ loggedOut: boolean }> => invoke("accounts:logout"),
  getAppCredentials: (): Promise<AppCredentialsStatus> => invoke("credentials:get"),
  saveAppCredentials: (credentials: TelegramCredentialsInput): Promise<AppCredentialsStatus> => invoke("credentials:save", credentials),
  startAuth: (credentials?: TelegramCredentialsInput): Promise<{ authId: string }> =>
    invoke("auth:start", credentials),
  submitAuth: (input: AuthPromptInput): Promise<void> => invoke("auth:submit", input),
  cancelAuth: (authId: string): Promise<void> => invoke("auth:cancel", authId),
  onAuthEvent: (listener: (event: AuthEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: AuthEvent) => listener(value);
    ipcRenderer.on("auth:event", handler);
    return () => ipcRenderer.removeListener("auth:event", handler);
  },
  getConfig: (): Promise<VersionedConfig> => invoke("config:get"),
  getChatStatuses: (): Promise<ChatRunStatus[]> => invoke("chats:status"),
  getLatestFailedChatIds: (): Promise<string[]> => invoke("chats:latest-failed"),
  updateConfig: (input: ConfigUpdateInput): Promise<{ config: VersionedConfig["config"]; revision: string }> => invoke("config:update", input),
  listDialogs: (filter: DialogPageInput): Promise<DialogPageResult> => invoke("dialogs:list", filter),
  getRuntimeStatus: (): Promise<RuntimeSnapshot> => invoke("scheduler:get-status"),
  startScheduler: (): Promise<RuntimeSnapshot> => invoke("scheduler:start"),
  stopScheduler: (): Promise<RuntimeSnapshot> => invoke("scheduler:stop"),
  startRun: (): Promise<{ runId: number | null }> => invoke("runs:start"),
  rerunChats: (chatIds: string[]): Promise<{ runId: number | null }> => invoke("runs:rerun-chats", chatIds),
  cancelRun: (runId: number): Promise<{ cancelled: boolean }> => invoke("runs:cancel", runId),
  onRuntimeEvent: (listener: (event: SequencedRuntimeEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: SequencedRuntimeEvent) => listener(value);
    ipcRenderer.on("runtime:event", handler);
    return () => ipcRenderer.removeListener("runtime:event", handler);
  },
  listHistory: (filter: HistoryFilterInput = {}): Promise<HistoryPageResult> => invoke("history:list", filter),
  getHistoryRun: (runId: number): Promise<HistoryRunResult> => invoke("history:get", runId),
  getDailyStats: (filter: DailyStatsInput = {}): Promise<DailyStatsResult> => invoke("stats:daily", filter),
  clearHistory: (): Promise<void> => invoke("history:clear"),
  resetCheckpoint: (): Promise<void> => invoke("history:reset-checkpoint"),
};

contextBridge.exposeInMainWorld("tsSigner", tsSignerApi);
