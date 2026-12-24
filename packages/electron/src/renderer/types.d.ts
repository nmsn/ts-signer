import type { AccountProfile, ChatRunStatus } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { AppIcon } from "../shared/app-icon.js";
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

declare global {
  interface Window {
    tsSigner: {
      getAppInfo(): Promise<AppInfo>;
      getSettings(): Promise<DesktopSettings>;
      setAppIcon(appIcon: AppIcon): Promise<void>;
      selectWorkdir(): Promise<WorkspaceSnapshot>;
      listProfiles(): Promise<AccountProfile[]>;
      createProfile(name: string): Promise<WorkspaceSnapshot>;
      selectProfile(name: string): Promise<WorkspaceSnapshot>;
      logoutProfile(): Promise<{ loggedOut: boolean }>;
      getAppCredentials(): Promise<AppCredentialsStatus>;
      saveAppCredentials(credentials: TelegramCredentialsInput): Promise<AppCredentialsStatus>;
      startAuth(credentials?: TelegramCredentialsInput): Promise<{ authId: string }>;
      submitAuth(input: AuthPromptInput): Promise<void>;
      cancelAuth(authId: string): Promise<void>;
      onAuthEvent(listener: (event: AuthEvent) => void): () => void;
      getConfig(): Promise<VersionedConfig>;
      getChatStatuses(): Promise<ChatRunStatus[]>;
      getLatestFailedChatIds(): Promise<string[]>;
      updateConfig(input: ConfigUpdateInput): Promise<{ config: VersionedConfig["config"]; revision: string }>;
      listDialogs(filter: DialogPageInput): Promise<DialogPageResult>;
      getRuntimeStatus(): Promise<RuntimeSnapshot>;
      startScheduler(): Promise<RuntimeSnapshot>;
      stopScheduler(): Promise<RuntimeSnapshot>;
      startRun(): Promise<{ runId: number | null }>;
      rerunChats(chatIds: string[]): Promise<{ runId: number | null }>;
      cancelRun(runId: number): Promise<{ cancelled: boolean }>;
      onRuntimeEvent(listener: (event: SequencedRuntimeEvent) => void): () => void;
      listHistory(filter?: HistoryFilterInput): Promise<HistoryPageResult>;
      getHistoryRun(runId: number): Promise<HistoryRunResult>;
      getDailyStats(filter?: DailyStatsInput): Promise<DailyStatsResult>;
      clearHistory(): Promise<void>;
      resetCheckpoint(): Promise<void>;
    };
  }
}
