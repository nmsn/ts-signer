export const CORE_VERSION = "0.1.0";

export {
  resolveWorkdir,
  normalizeAccountName,
  resolveAccountWorkdir,
  workdirPaths,
  ensureWorkdir,
} from "./paths.js";
export {
  acquireWorkdirLock,
  withWorkdirLock,
  WorkdirBusyError,
  type WorkdirLock,
} from "./lock.js";
export {
  createAccountProfile,
  listAccountProfiles,
  logoutAccountProfile,
  type AccountProfile,
} from "./accounts.js";
export {
  signerConfigSchema,
  parseSignAt,
  loadConfig,
  saveConfig,
  type SignerConfig,
  type SignChat,
  type SignAction,
} from "./config.js";
export {
  createDefaultChat,
  mergeChatSelection,
  normalizeChatKey,
  parseChatTarget,
  parseChatTargets,
  type ChatTarget,
  type DefaultChatOptions,
} from "./config-edit.js";
export {
  JsonSignRecordStore,
  SqliteSignRecordStore,
  HistoryStoreWriteLockRequiredError,
  HistoryStoreNotFoundError,
  type SignRecordStore,
  type SignHistoryStore,
  type SignHistoryAction,
  type SignHistoryActionStatus,
  type SignHistoryCursor,
  type SignRunTrigger,
  type SignHistoryRun,
  type SignHistoryChat,
  type SignHistorySummary,
  type SignHistoryPage,
  type RunFilter,
  type DailyHistoryStat,
  type DailyHistoryStatFilter,
  type ChatRunStatus,
  type ChatRunReply,
  type SignHistoryReply,
  type SignExecutionStatus,
  type SignReplySenderType,
} from "./store.js";
export { needSign, computeNextRun, type SignState } from "./schedule.js";
export { runScheduler, type SchedulerOptions } from "./scheduler.js";
export {
  RuntimeError,
  SignerRuntime,
  type RuntimeConnection,
  type TelegramAccountIdentity,
  type RuntimeActiveRun,
  type RuntimePhase,
  type RuntimeStatus,
  type SignRunHandle,
  type SignerRuntimeEvent,
  type SignerRuntimeOptions,
} from "./runtime.js";
export { findButtonByText } from "./keyboard.js";
export {
  signOnce,
  type IncomingButton,
  type IncomingMessage,
  type ObservedMessage,
  type IncomingWatch,
  type SignReply,
  type SignActionResult,
  type SignChatResult,
  type SignRunResult,
  type SignRunEvent,
  type TelegramBridge,
} from "./signer.js";
export {
  loadAppCredentials,
  saveAppCredentials,
  maskAppCredentials,
  type AppCredentials,
  type MaskedAppCredentials,
} from "./app-credentials.js";
export {
  loadCredentials,
  saveCredentials,
  resolveCredentials,
  type TelegramCredentials,
} from "./credentials.js";
export {
  createTelegramBridge,
  createTelegramClient,
  loginAndListDialogs,
  listDialogs,
  listDialogPage,
  resolveChat,
  withFloodRetry,
  type DialogCursor,
  type DialogFilter,
  type DialogPage,
  type DialogPageFilter,
  type DialogSummary,
} from "./client.js";
export {
  startTelegramClient,
  type AuthCallbacks,
  type AuthCodeDelivery,
  type AuthPromptKind,
} from "./auth.js";
