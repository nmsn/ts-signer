import type { AuthCallbacks } from "./auth.js";
import type { TelegramCredentials } from "./credentials.js";
import { startTelegramClient } from "./auth.js";
import {
  isAuthenticationError,
  isAuthenticationErrorCode,
} from "./auth-errors.js";
import {
  createTelegramBridge,
  createTelegramClient,
  listDialogPage as listTelegramDialogPage,
  listDialogs as listTelegramDialogs,
  resolveChat as resolveTelegramChat,
  type DialogPage,
  type DialogPageFilter,
  type DialogFilter,
  type DialogSummary,
} from "./client.js";
import type { SignerConfig } from "./config.js";
import { acquireWorkdirLock, type WorkdirLock } from "./lock.js";
import { computeNextRun } from "./schedule.js";
import { sleepWithSignal } from "./sleep.js";
import {
  SqliteSignRecordStore,
  type SignHistoryStore,
  type SignRunTrigger,
} from "./store.js";
import {
  signOnce,
  type SignRunEvent,
  type SignRunResult,
  type TelegramBridge,
} from "./signer.js";

export type RuntimePhase =
  | "idle"
  | "scheduled"
  | "running"
  | "stopping"
  | "paused"
  | "error";

export type RuntimeStatus = {
  phase: RuntimePhase;
  account: TelegramAccountIdentity | null;
  nextRunAt: Date | null;
  activeRun: RuntimeActiveRun | null;
  lastRun: SignRunResult | null;
  errorCode: string | null;
};

export type RuntimeActiveRun = {
  runId: number;
  trigger: SignRunTrigger;
  currentChatId: string | null;
  completedChats: number;
  totalChats: number;
  cancelRequested: boolean;
};

export type SignRunHandle = {
  runId: number | null;
  result: Promise<SignRunResult>;
};

export type TelegramAccountIdentity = {
  id: string;
  displayName: string;
  username: string | null;
  isBot: boolean;
};

export type SignerRuntimeEvent =
  | SignRunEvent
  | { type: "runtime-status"; status: RuntimeStatus }
  | {
      type: "run-skipped";
      reason: "already_signed" | "no_enabled_chats" | "run_in_progress";
      scheduledAt: Date;
      message: string;
    }
  | { type: "runtime-error"; code: string; message: string };

export type RuntimeConnection = {
  account: TelegramAccountIdentity;
  bridge: TelegramBridge;
  listDialogs(filter?: DialogFilter): Promise<DialogSummary[]>;
  listDialogPage(filter?: DialogPageFilter): Promise<DialogPage>;
  resolveChat(idOrUsername: number | string): Promise<DialogSummary>;
  close(): Promise<void>;
};

export type SignerRuntimeOptions = {
  workdir: string;
  config: SignerConfig;
  credentials?: TelegramCredentials;
  authCallbacks?: AuthCallbacks;
  connect?: (
    workdir: string,
    authCallbacks?: AuthCallbacks,
  ) => Promise<RuntimeConnection>;
  openStore?: (workdir: string) => SignHistoryStore & { close(): void };
  getNow?: () => Date;
  random?: () => number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
};

export class RuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RuntimeError";
  }
}

export class SignerRuntime {
  private config: SignerConfig;
  private readonly connect: NonNullable<SignerRuntimeOptions["connect"]>;
  private readonly openStore: NonNullable<SignerRuntimeOptions["openStore"]>;
  private readonly getNow: () => Date;
  private readonly random: () => number;
  private readonly sleep: NonNullable<SignerRuntimeOptions["sleep"]>;
  private readonly listeners = new Set<(event: SignerRuntimeEvent) => void>();
  private readonly status: RuntimeStatus = {
    phase: "idle",
    account: null,
    nextRunAt: null,
    activeRun: null,
    lastRun: null,
    errorCode: null,
  };
  private store?: SignHistoryStore & { close(): void };
  private connection?: RuntimeConnection;
  private releaseLock?: WorkdirLock;
  private opening?: Promise<void>;
  private activeRun?: Promise<SignRunResult>;
  private activeRunController?: AbortController;
  private schedulerController?: AbortController;
  private schedulerTask?: Promise<void>;
  private schedulerWake?: () => void;
  private schedulerWoken = false;
  private pendingConfig?: SignerConfig;
  private pendingRunIdResolver?: (runId: number) => void;
  private closed = false;

  constructor(private readonly options: SignerRuntimeOptions) {
    this.config = options.config;
    this.getNow = options.getNow ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? sleepWithSignal;
    this.openStore =
      options.openStore ?? ((workdir) => new SqliteSignRecordStore(workdir));
    this.connect =
      options.connect ?? ((workdir, callbacks) => connectTelegram(workdir, callbacks, options.credentials));
  }

  getStatus(): RuntimeStatus {
    return {
      ...this.status,
      activeRun: this.status.activeRun ? { ...this.status.activeRun } : null,
    };
  }

  subscribe(listener: (event: SignerRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async runOnce(options: {
    force?: boolean;
    trigger?: SignRunTrigger;
  } = {}): Promise<SignRunHandle> {
    return this.startRun(options);
  }

  async rerunChats(chatIds: Array<number | string>): Promise<SignRunHandle> {
    if (!Array.isArray(chatIds) || chatIds.length === 0) {
      throw new RuntimeError("INVALID_CHAT_IDS", "At least one chat ID is required.");
    }
    return this.startRun({
      force: true,
      trigger: "manual",
      chatIds,
      advanceCheckpoint: false,
    });
  }

  private async startRun(options: {
    force?: boolean;
    trigger?: SignRunTrigger;
    chatIds?: Array<number | string>;
    advanceCheckpoint?: boolean;
  } = {}): Promise<SignRunHandle> {
    this.ensureOpen();
    const requestedChatIds = options.chatIds
      ? new Set(options.chatIds.map((chatId) => String(chatId)))
      : undefined;
    const enabledChatCount = this.config.chats.filter(
      (chat) =>
        chat.enabled !== false &&
        (!requestedChatIds || requestedChatIds.has(String(chat.chat_id))),
    ).length;
    if (enabledChatCount === 0) {
      return {
        runId: null,
        result: Promise.resolve({
          skipped: true,
          skipReason: "no_enabled_chats",
          success: true,
          chats: [],
        }),
      };
    }

    try {
      await this.initialize();
    } catch (error) {
      const code = errorCode(error);
      this.status.phase = "error";
      this.status.errorCode = code;
      this.publish({ type: "runtime-error", code, message: errorMessage(error) });
      this.publishStatus();
      throw error;
    }
    this.ensureOpen();
    if (this.activeRun) {
      throw new RuntimeError("RUN_IN_PROGRESS", "A sign-in round is already running.");
    }

    this.status.phase = "running";
    this.status.errorCode = null;
    this.publishStatus();

    const controller = new AbortController();
    let resolveRunId: (runId: number) => void = () => {};
    const runIdPromise = new Promise<number | null>((resolve) => {
      resolveRunId = resolve;
    });
    this.pendingRunIdResolver = resolveRunId;
    const run = this.executeRun(options, controller.signal)
      .catch((error) => {
        const code = errorCode(error);
        this.status.phase = "error";
        this.status.errorCode = code;
        this.publish({ type: "runtime-error", code, message: errorMessage(error) });
        throw error;
      })
      .finally(() => {
        this.activeRun = undefined;
        this.activeRunController = undefined;
        this.pendingRunIdResolver = undefined;
        if (this.pendingConfig) {
          this.config = this.pendingConfig;
          this.pendingConfig = undefined;
          this.schedulerWake?.();
        }
        if (
          this.status.phase !== "error" &&
          this.status.phase !== "paused"
        ) {
          this.status.phase = this.schedulerController ? "scheduled" : "idle";
        }
        this.status.activeRun = null;
        this.publishStatus();
      });
    this.activeRun = run;
    this.activeRunController = controller;
    const runId = await Promise.race([
      runIdPromise,
      run.then(
        () => null,
        () => null,
      ),
    ]);
    return { runId, result: run };
  }

  async listDialogs(filter: DialogFilter = {}): Promise<DialogSummary[]> {
    await this.initialize();
    return this.requireConnection().listDialogs(filter);
  }

  async listDialogPage(filter: DialogPageFilter = {}): Promise<DialogPage> {
    await this.initialize();
    return this.requireConnection().listDialogPage(filter);
  }

  async resolveChat(idOrUsername: number | string): Promise<DialogSummary> {
    await this.initialize();
    return this.requireConnection().resolveChat(idOrUsername);
  }

  reloadConfig(config: SignerConfig): void {
    this.ensureOpen();
    if (this.activeRun) {
      this.pendingConfig = config;
      return;
    }
    this.config = config;
    this.schedulerWake?.();
    this.publishStatus();
  }

  cancelRun(runId?: number): boolean {
    const activeRun = this.status.activeRun;
    if (
      !this.activeRun ||
      !this.activeRunController ||
      !activeRun ||
      (runId !== undefined && runId !== activeRun.runId)
    ) {
      return false;
    }
    this.status.phase = "stopping";
    activeRun.cancelRequested = true;
    this.publishStatus();
    this.activeRunController.abort();
    return true;
  }

  async startScheduler(): Promise<void> {
    this.ensureOpen();
    if (this.schedulerController) return;
    if (this.activeRun) {
      throw new RuntimeError("RUN_IN_PROGRESS", "A sign-in round is already running.");
    }
    if (this.enabledChatCount() === 0) {
      this.status.phase = "paused";
      this.status.nextRunAt = null;
      this.publishStatus();
      return;
    }

    await this.initialize();
    if (this.schedulerController) return;
    const controller = new AbortController();
    this.schedulerController = controller;
    this.status.phase = "scheduled";
    this.status.errorCode = null;
    this.publishStatus();
    this.schedulerTask = this.runSchedulerLoop(controller.signal);
  }

  async stopScheduler(): Promise<void> {
    const controller = this.schedulerController;
    if (!controller) return;
    this.status.phase = "stopping";
    this.status.nextRunAt = null;
    this.publishStatus();
    controller.abort();
    this.schedulerWake?.();
    await this.schedulerTask?.catch(() => {});
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.opening) {
      await this.opening.catch(() => {});
    }
    if (this.schedulerController) {
      this.schedulerController.abort();
      this.cancelRun();
      this.schedulerWake?.();
      await this.schedulerTask?.catch(() => {});
    }
    if (this.activeRun) {
      this.cancelRun();
      await this.activeRun.catch(() => {});
    }

    let closeError: unknown;
    try {
      await this.connection?.close();
    } catch (error) {
      closeError = error;
    }
    this.connection = undefined;
    this.status.account = null;
    try {
      this.store?.close();
    } catch (error) {
      closeError ??= error;
    }
    this.store = undefined;
    try {
      this.releaseLock?.();
    } catch (error) {
      closeError ??= error;
    }
    this.releaseLock = undefined;
    this.status.phase = "idle";
    this.status.nextRunAt = null;
    this.publishStatus();
    if (closeError) throw closeError;
  }

  private enabledChatCount(): number {
    return this.config.chats.filter((chat) => chat.enabled !== false).length;
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new RuntimeError("RUNTIME_CLOSED", "The signer runtime is closed.");
    }
  }

  private async initialize(): Promise<void> {
    if (this.store && this.connection) return;
    if (this.opening) {
      await this.opening;
      return;
    }

    this.opening = this.openResources();
    try {
      await this.opening;
    } finally {
      this.opening = undefined;
    }
  }

  private async openResources(): Promise<void> {
    const release = acquireWorkdirLock(this.options.workdir);
    let store: (SignHistoryStore & { close(): void }) | undefined;
    try {
      store = this.openStore(this.options.workdir);
      store.recoverInterruptedRuns(this.getNow());
      const connection = await this.connect(
        this.options.workdir,
        this.options.authCallbacks,
      );
      if (this.closed) {
        await connection.close().catch(() => {});
        try {
          store.close();
        } catch {}
        release();
        return;
      }
      this.store = store;
      this.connection = connection;
      this.status.account = connection.account;
      this.releaseLock = release;
      this.publishStatus();
    } catch (error) {
      let closeError: unknown;
      try {
        store?.close();
      } catch (errorDuringClose) {
        closeError = errorDuringClose;
      }
      release();
      if (closeError) {
        throw new AggregateError(
          [error, closeError],
          "Runtime initialization and store cleanup both failed.",
        );
      }
      throw error;
    }
  }

  private async executeRun(options: {
    force?: boolean;
    trigger?: SignRunTrigger;
    chatIds?: Array<number | string>;
    advanceCheckpoint?: boolean;
  }, signal: AbortSignal): Promise<SignRunResult> {
    const store = this.store;
    const connection = this.connection;
    if (!store || !connection) {
      throw new RuntimeError("RUNTIME_NOT_READY", "The signer runtime is not connected.");
    }

    const result = await signOnce({
      config: this.config,
      bridge: connection.bridge,
      store,
      force: options.force ?? true,
      trigger: options.trigger ?? "manual",
      ...(options.chatIds ? { chatIds: options.chatIds } : {}),
      advanceCheckpoint: options.advanceCheckpoint ?? true,
      now: this.getNow(),
      replyTimeoutMs: this.config.reply_timeout_seconds * 1_000,
      signal,
      onEvent: (event) => this.handleRunEvent(event),
    });
    this.status.lastRun = result;
    this.status.nextRunAt = null;
    this.publishStatus();
    return result;
  }

  private async runSchedulerLoop(signal: AbortSignal): Promise<void> {
    let startupCheck = true;
    try {
      while (!signal.aborted) {
        const enabledChatCount = this.enabledChatCount();
        if (enabledChatCount === 0) {
          this.status.phase = "paused";
          this.status.nextRunAt = null;
          this.publishStatus();
          await this.waitForSchedulerWake(signal);
          continue;
        }

        if (!startupCheck) {
          const now = this.getNow();
          const nextRunAt = computeNextRun(
            this.config.sign_at,
            now,
            this.config.random_seconds,
            this.random,
            this.config.timezone,
          );
          this.status.phase = "scheduled";
          this.status.nextRunAt = nextRunAt;
          this.publishStatus();
          await this.sleepForScheduler(
            Math.max(0, nextRunAt.getTime() - now.getTime()),
            signal,
          );
          if (signal.aborted) break;
          if (this.schedulerWoken) {
            this.schedulerWoken = false;
            continue;
          }
        }
        startupCheck = false;

        try {
          const { result } = await this.runOnce({
            force: false,
            trigger: "scheduled",
          });
          const runResult = await result;
          if (runResult.skipped) {
            this.publish({
              type: "run-skipped",
              reason: runResult.skipReason ?? "already_signed",
              scheduledAt: this.getNow(),
              message:
                runResult.skipReason === "no_enabled_chats"
                  ? "No enabled chats; skipped."
                  : "Today's check-in is already complete; skipped.",
            });
          }
          if (
            runResult.errorCode &&
            isAuthenticationErrorCode(runResult.errorCode)
          ) {
            this.status.phase = "paused";
            this.status.errorCode = runResult.errorCode;
            this.publish({
              type: "runtime-error",
              code: runResult.errorCode,
              message:
                "Authentication failed. Sign in again and restart scheduling.",
            });
            this.publishStatus();
            return;
          }
        } catch (error) {
          if (signal.aborted) break;
          const code = errorCode(error);
          if (code === "RUN_IN_PROGRESS") {
            this.publish({
              type: "run-skipped",
              reason: "run_in_progress",
              scheduledAt: this.getNow(),
              message: "A round is already running; waiting for the next cron time.",
            });
          } else if (isAuthenticationError(error)) {
            this.status.phase = "paused";
            this.status.errorCode = code;
            this.publish({
              type: "runtime-error",
              code,
              message: "Authentication failed. Sign in again and restart scheduling.",
            });
            this.publishStatus();
            return;
          } else {
            this.status.phase = "error";
            this.status.errorCode = code;
            this.publish({
              type: "runtime-error",
              code,
              message: errorMessage(error),
            });
            this.publishStatus();
            await this.sleepForScheduler(30_000, signal);
            if (this.schedulerWoken) this.schedulerWoken = false;
          }
        }
      }
    } finally {
      if (this.schedulerController?.signal === signal) {
        this.schedulerController = undefined;
        this.schedulerTask = undefined;
      }
      this.schedulerWake = undefined;
      this.status.nextRunAt = null;
      if (
        this.status.phase === "scheduled" ||
        this.status.phase === "stopping"
      ) {
        this.status.phase = "idle";
      }
      this.publishStatus();
    }
  }

  private waitForSchedulerWake(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        signal.removeEventListener("abort", finish);
        if (this.schedulerWake === finish) this.schedulerWake = undefined;
        resolve();
      };
      this.schedulerWake = finish;
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
  }

  private sleepForScheduler(
    milliseconds: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    const delayController = new AbortController();
    const wake = () => {
      this.schedulerWoken = true;
      delayController.abort();
    };
    signal.addEventListener("abort", wake, { once: true });
    this.schedulerWake = wake;

    return this.sleep(milliseconds, delayController.signal).finally(() => {
      signal.removeEventListener("abort", wake);
      if (this.schedulerWake === wake) this.schedulerWake = undefined;
    });
  }

  private handleRunEvent(event: SignRunEvent): void {
    if (event.type === "run-started") {
      this.status.activeRun = {
        runId: event.runId,
        trigger: event.trigger,
        currentChatId: null,
        completedChats: 0,
        totalChats: event.chatCount,
        cancelRequested: false,
      };
      this.pendingRunIdResolver?.(event.runId);
    } else if (event.type === "chat-started") {
      if (this.status.activeRun) {
        this.status.activeRun.currentChatId = event.chatId;
      }
    } else if (event.type === "chat-finished") {
      if (this.status.activeRun) {
        this.status.activeRun.completedChats += 1;
        this.status.activeRun.currentChatId = null;
      }
    } else if (event.type === "run-finished") {
      this.status.activeRun = null;
      this.status.lastRun = event.result;
    }
    this.publish(event);
    this.publishStatus();
  }

  private requireConnection(): RuntimeConnection {
    if (!this.connection) {
      throw new RuntimeError("RUNTIME_NOT_READY", "The signer runtime is not connected.");
    }
    return this.connection;
  }

  private publishStatus(): void {
    this.publish({ type: "runtime-status", status: this.getStatus() });
  }

  private publish(event: SignerRuntimeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

async function connectTelegram(
  workdir: string,
  authCallbacks?: AuthCallbacks,
  credentials?: TelegramCredentials,
): Promise<RuntimeConnection> {
  const client = createTelegramClient(workdir, credentials);
  try {
    let user;
    if (authCallbacks) {
      user = await startTelegramClient(client, authCallbacks);
    } else {
      user = await client.start();
    }
    const displayName = [user.firstName, user.lastName].filter(Boolean).join(" ");
    return {
      account: {
        id: String(user.id),
        displayName: displayName || user.username || String(user.id),
        username: user.username ?? null,
        isBot: user.isBot,
      },
      bridge: createTelegramBridge(client),
      listDialogs: (filter) => listTelegramDialogs(client, filter),
      listDialogPage: (filter) => listTelegramDialogPage(client, filter),
      resolveChat: (idOrUsername) => resolveTelegramChat(client, idOrUsername),
      close: () => client.destroy(),
    };
  } catch (error) {
    await client.destroy();
    throw error;
  }
}

function errorCode(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return "RUNTIME_ERROR";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

