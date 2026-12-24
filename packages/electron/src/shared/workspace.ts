import type { AccountProfile, DailyHistoryStat, DialogPage, DialogPageFilter, RuntimeStatus, RunFilter, SignHistoryPage, SignHistoryRun, SignerConfig } from "@ts-signer/core";
import type { AppIcon } from "./app-icon.js";

export type DesktopSettings = {
  baseWorkdir: string;
  activeProfile: string;
  activeWorkdir: string;
  appIcon: AppIcon;
};

export type WorkspaceSnapshot = DesktopSettings & {
  profiles: AccountProfile[];
};

export type TelegramCredentialsInput = { apiId: number; apiHash: string };
export type AppCredentialsStatus = { apiId: string; apiHash: string; source: "env" | "file" } | null;
export type AuthPromptEvent = {
  type: "auth-prompt";
  authId: string;
  requestId: number;
  kind: "phone" | "code" | "password";
};
export type AuthEvent =
  | AuthPromptEvent
  | { type: "auth-code-sent"; authId: string; delivery: { type: string; timeout: number; length: number; beginning?: string } }
  | { type: "auth-invalid"; authId: string; kind: "code" | "password" }
  | { type: "auth-finished"; authId: string; user: { id: string | number; firstName?: string; username?: string } }
  | { type: "auth-failed"; authId: string; message: string }
  | { type: "auth-cancelled"; authId: string };
export type AuthPromptInput = { authId: string; requestId: number; value: string };
export type VersionedConfig = { config: SignerConfig; revision: string | null };
export type ConfigUpdateInput = { expectedRevision: string | null; config: SignerConfig };
export type DialogPageInput = DialogPageFilter;
export type DialogPageResult = DialogPage;
export type SequencedRuntimeEvent = { sequence: number; event: unknown };
export type RuntimeSnapshot = { status: RuntimeStatus; latestEventSequence: number; events: SequencedRuntimeEvent[] };
export type HistoryFilterInput = Omit<RunFilter, "from" | "to"> & { from?: string; to?: string };
export type HistoryPageResult = SignHistoryPage;
export type HistoryRunResult = SignHistoryRun | null;
export type DailyStatsInput = { from?: string; to?: string; chatId?: string; timezone?: string };
export type DailyStatsResult = DailyHistoryStat[];
