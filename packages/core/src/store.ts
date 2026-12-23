import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { workdirPaths } from "./paths.js";
import type { SignState } from "./schedule.js";
import { formatLocalDateString } from "./schedule.js";
import type { SignAction } from "./config.js";
import type { SignChatResult, SignRunResult } from "./signer.js";

export type SignRunTrigger = "scheduled" | "manual";
export type SignExecutionStatus = "running" | "success" | "partial" | "failed";
export type SignReplySenderType =
  | "bot"
  | "human"
  | "channel"
  | "anonymous"
  | "unknown";

export type SignHistoryReply = {
  sentMessageId: number;
  messageId: number;
  receivedAt: string;
  senderId: number | null;
  senderName: string;
  senderType: SignReplySenderType;
  replyToMessageId: number | null;
  relation: "direct_reply" | "time_window";
  text: string;
};

export type SignHistoryActionStatus =
  | "success"
  | "failed"
  | "cancelled"
  | "unknown";

export type SignHistoryAction = {
  position: number;
  type: SignAction["type"];
  resultStatus: SignHistoryActionStatus;
  startedAt: string;
  finishedAt: string;
  errorCode: string | null;
};

export type SignHistoryChat = {
  chatId: string;
  chatName: string | null;
  position: number;
  startedAt: string;
  finishedAt: string;
  actionStatus: "success" | "failed";
  confirmationStatus: "unverified";
  error: string | null;
  actions: SignHistoryAction[];
  replies: SignHistoryReply[];
};

export type SignHistoryRun = {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  trigger: SignRunTrigger;
  executionStatus: SignExecutionStatus;
  terminationReason: "cancelled" | "interrupted" | null;
  errorCode: string | null;
  chats: SignHistoryChat[];
};

export type SignHistoryCursor = {
  startedAt: string;
  id: number;
};

export type RunFilter = {
  limit?: number;
  cursor?: SignHistoryCursor;
  from?: Date;
  to?: Date;
  chatId?: string;
  status?: SignExecutionStatus;
  trigger?: SignRunTrigger;
};

export type SignHistorySummary = Omit<SignHistoryRun, "chats"> & {
  chatCount: number;
  successfulChats: number;
  failedChats: number;
};

export type SignHistoryPage = {
  runs: SignHistorySummary[];
  total: number;
  nextCursor: SignHistoryCursor | null;
};

export type DailyHistoryStat = {
  date: string;
  totalRuns: number;
  successfulRuns: number;
  partialRuns: number;
  failedRuns: number;
  cancelledRuns: number;
  interruptedRuns: number;
  successfulChats: number;
  failedChats: number;
  successfulActions: number;
  failedActions: number;
};

export type DailyHistoryStatFilter = {
  from?: Date;
  to?: Date;
  chatId?: string;
  timezone?: string;
};

export type ChatRunReply = {
  text: string;
  senderName: string;
  senderType: SignReplySenderType;
  receivedAt: string;
};

export type ChatRunStatus = {
  chatId: string;
  runId: number | null;
  executionStatus: SignExecutionStatus | null;
  actionStatus: "success" | "failed" | null;
  confirmationStatus: "unverified" | null;
  error: string | null;
  latestReply: ChatRunReply | null;
  finishedAt: string | null;
  executedToday: boolean;
};

export class HistoryStoreWriteLockRequiredError extends Error {
  readonly code = "HISTORY_WRITE_LOCK_REQUIRED";

  constructor(workdir: string) {
    super(`Opening or upgrading history requires the profile lock: ${workdir}`);
    this.name = "HistoryStoreWriteLockRequiredError";
  }
}

export class HistoryStoreNotFoundError extends Error {
  readonly code = "HISTORY_NOT_FOUND";

  constructor(workdir: string) {
    super(`No history database exists for this profile: ${workdir}`);
    this.name = "HistoryStoreNotFoundError";
  }
}

export interface SignRecordStore {
  load(): SignState;
  markSigned(at: Date, timezone?: string): void;
}

export interface SignHistoryStore extends SignRecordStore {
  beginRun(startedAt: Date, trigger: SignRunTrigger): number;
  recordChat(
    runId: number,
    result: SignChatResult,
    startedAt: Date,
    finishedAt: Date,
  ): void;
  finishRun(
    runId: number,
    result: SignRunResult,
    finishedAt: Date,
    options?: { advanceCheckpoint?: boolean },
  ): void;
  listRuns(limit: number): SignHistoryRun[];
  queryRuns(filter?: RunFilter): SignHistoryPage;
  getRun(runId: number): SignHistoryRun | null;
  getDailyStats(filter?: DailyHistoryStatFilter): DailyHistoryStat[];
  getChatStatuses(chatIds: string[], at: Date, timezone?: string): ChatRunStatus[];
  getLatestFailedChatIds(): string[];
  recoverInterruptedRuns(at: Date): number;
  clearHistory(): void;
  resetCheckpoint(): void;
}

type RunRow = {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger: SignRunTrigger;
  execution_status: SignExecutionStatus;
  termination_reason: "cancelled" | "interrupted" | null;
  error_code: string | null;
};

type PageRunRow = Omit<RunRow, "termination_reason" | "error_code"> & {
  termination_reason: RunRow["termination_reason"];
  error_code: RunRow["error_code"];
  chat_count: number;
  successful_chats: number;
  failed_chats: number;
};

type ChatRow = {
  id: number;
  chat_id: string;
  chat_name: string | null;
  position: number;
  started_at: string;
  finished_at: string;
  action_status: "success" | "failed";
  confirmation_status: "unverified";
  error: string | null;
};

type ActionRow = {
  position: number;
  type: SignAction["type"];
  result_status: SignHistoryActionStatus;
  started_at: string;
  finished_at: string;
  error_code: string | null;
};

type DailyStatRow = {
  run_id: number;
  started_at: string;
  execution_status: SignExecutionStatus;
  termination_reason: RunRow["termination_reason"];
  chat_run_id: number | null;
  action_status: "success" | "failed" | null;
  action_id: number | null;
  result_status: SignHistoryActionStatus | null;
};

type DailyStatAccumulator = DailyHistoryStat & {
  runsSeen: Set<number>;
  chatsSeen: Set<number>;
  actionsSeen: Set<number>;
};

type ReplyRow = {
  sent_message_id: number;
  message_id: number;
  received_at: string;
  sender_id: number | null;
  sender_name: string;
  sender_type: SignReplySenderType;
  reply_to_message_id: number | null;
  relation: "direct_reply" | "time_window";
  text: string;
};

const emptyState = (): SignState => ({
  last_signed_date: null,
  last_signed_at: null,
});

const toIsoString = (date: Date): string => date.toISOString();

function summarizeErrors(result: SignChatResult): string | null {
  const errors = result.actions.flatMap((action, index) =>
    action.success
      ? []
      : [`${index + 1}. ${action.error ?? "Action failed"}`],
  );
  return errors.length > 0 ? errors.join("; ").slice(0, 2_000) : null;
}

const telegramErrorCodePattern = /\b([A-Z][A-Z0-9_]{2,63})\b/;

const knownTelegramErrors = new Set([
  "CHAT_WRITE_FORBIDDEN",
  "CHAT_ADMIN_REQUIRED",
  "CHANNEL_PRIVATE",
  "CHANNEL_INVALID",
  "PEER_ID_INVALID",
  "USER_BANNED_IN_CHANNEL",
  "CHAT_RESTRICTED",
  "MESSAGE_DELETE_FORBIDDEN",
  "BUTTON_DATA_INVALID",
  "MESSAGE_NOT_MODIFIED",
  "MESSAGE_ID_INVALID",
  "QUERY_ID_INVALID",
  "BOT_RESPONSE_TIMEOUT",
  "FLOOD_WAIT",
  "FLOOD_PREMIUM_WAIT",
  "AUTH_KEY_UNREGISTERED",
  "AUTH_KEY_INVALID",
  "SESSION_REVOKED",
  "SESSION_EXPIRED",
  "USER_DEACTIVATED",
  "AUTH_REQUIRED",
  "TIMEOUT",
  "CONNECTION_FAILED",
  "NETWORK_ERROR",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
]);

function actionErrorCode(error: string | undefined): string | null {
  if (!error) return null;
  if (/No callback button/i.test(error)) return "BUTTON_TIMEOUT";
  const match = telegramErrorCodePattern.exec(error)?.[1];
  if (match && knownTelegramErrors.has(match)) return match;
  if (/FLOOD_WAIT/i.test(error)) return "FLOOD_WAIT";
  if (/timed?\s*out/i.test(error)) return "TIMEOUT";
  if (/network|socket|connection/i.test(error)) return "NETWORK_ERROR";
  return "ACTION_FAILED";
}

/** Legacy adapter retained for existing callers; the CLI now uses SQLite. */
export class JsonSignRecordStore implements SignRecordStore {
  private readonly statePath: string;

  constructor(workdir: string) {
    this.statePath = workdirPaths(workdir).state;
  }

  load(): SignState {
    if (!fs.existsSync(this.statePath)) {
      return emptyState();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<SignState>;
      return {
        last_signed_date: raw.last_signed_date ?? null,
        last_signed_at: raw.last_signed_at ?? null,
      };
    } catch {
      return emptyState();
    }
  }

  markSigned(at: Date, timezone?: string): void {
    const state: SignState = {
      last_signed_date: formatLocalDateString(at, timezone),
      last_signed_at: at.toISOString(),
    };
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  }
}

export class SqliteSignRecordStore implements SignHistoryStore {
  private readonly db: Database.Database;

  constructor(workdir: string, options: { readOnly?: boolean } = {}) {
    const paths = workdirPaths(workdir);
    if (options.readOnly && !fs.existsSync(paths.history)) {
      throw new HistoryStoreNotFoundError(workdir);
    }
    if (options.readOnly && fs.statSync(paths.history).size === 0) {
      throw new HistoryStoreWriteLockRequiredError(workdir);
    }
    if (!options.readOnly) {
      fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
    }
    this.db = new Database(paths.history, {
      ...(options.readOnly ? { readonly: true, fileMustExist: true } : {}),
    });
    if (!options.readOnly && process.platform !== "win32") {
      fs.chmodSync(paths.history, 0o600);
    }
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("busy_timeout = 5000");
    try {
      if (options.readOnly) {
      const version = this.db.pragma("user_version", { simple: true }) as number;
      if (version > 2) {
        this.db.close();
        throw new Error(`Unsupported history database version: ${version}`);
      }
      let state: unknown;
      try {
        state = this.db
          .prepare("SELECT singleton FROM sign_state WHERE singleton = 1")
          .get();
      } catch (error) {
        if (error instanceof Error && /no such table/i.test(error.message)) {
          this.db.close();
          throw new HistoryStoreWriteLockRequiredError(workdir);
        }
        throw error;
      }
      if (version !== 2 || !state) {
        this.db.close();
        throw new HistoryStoreWriteLockRequiredError(workdir);
      }
      return;
      }
      this.migrate();
      this.importLegacyState(paths.state);
    } catch (error) {
      if (this.db.open) this.db.close();
      throw error;
    }
  }

  private migrate(): void {
    let version = this.db.pragma("user_version", { simple: true }) as number;
    if (version > 1) {
      if (version > 2) {
        throw new Error(`Unsupported history database version: ${version}`);
      }
    }
    if (version === 2) {
      return;
    }
    if (version === 1) {
      this.backupVersionOneDatabase();
      this.migrateToVersionTwo();
      return;
    }

    const createSchema = this.db.transaction(() => {
      this.db.exec(`
      CREATE TABLE sign_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        last_signed_date TEXT,
        last_signed_at TEXT
      );

      CREATE TABLE sign_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        trigger TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
        execution_status TEXT NOT NULL CHECK (
          execution_status IN ('running', 'success', 'partial', 'failed')
        )
      );

      CREATE TABLE sign_run_chats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES sign_runs(id) ON DELETE CASCADE,
        chat_id TEXT NOT NULL,
        chat_name TEXT,
        position INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        action_status TEXT NOT NULL CHECK (action_status IN ('success', 'failed')),
        confirmation_status TEXT NOT NULL DEFAULT 'unverified'
          CHECK (confirmation_status IN ('unverified', 'confirmed', 'rejected', 'timeout')),
        error TEXT,
        UNIQUE (run_id, position)
      );

      CREATE TABLE sign_run_replies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_run_id INTEGER NOT NULL REFERENCES sign_run_chats(id) ON DELETE CASCADE,
        sent_message_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        received_at TEXT NOT NULL,
        sender_id INTEGER,
        sender_name TEXT NOT NULL,
        sender_type TEXT NOT NULL CHECK (
          sender_type IN ('bot', 'human', 'channel', 'anonymous', 'unknown')
        ),
        reply_to_message_id INTEGER,
        relation TEXT NOT NULL CHECK (relation IN ('direct_reply', 'time_window')),
        text TEXT NOT NULL
      );

      CREATE INDEX sign_runs_started_at_idx ON sign_runs(started_at DESC);
      CREATE INDEX sign_run_chats_run_id_idx ON sign_run_chats(run_id, position);
      CREATE INDEX sign_run_replies_chat_run_id_idx ON sign_run_replies(chat_run_id, received_at);
      `);
      this.db.pragma("user_version = 1");
    });
    createSchema();
    version = this.db.pragma("user_version", { simple: true }) as number;
    if (version === 1) {
      this.migrateToVersionTwo();
    }
  }

  private backupVersionOneDatabase(): void {
    const backupPath = path.join(
      path.dirname(this.db.name),
      "history.sqlite-v1.bak",
    );
    if (fs.existsSync(backupPath)) return;
    this.db.prepare("VACUUM INTO ?").run(backupPath);
    if (process.platform !== "win32") {
      fs.chmodSync(backupPath, 0o600);
    }
  }

  private migrateToVersionTwo(): void {
    const migrate = this.db.transaction(() => {
      this.db.exec(`
        ALTER TABLE sign_runs ADD COLUMN termination_reason TEXT
          CHECK (termination_reason IS NULL OR termination_reason IN ('cancelled', 'interrupted'));
        ALTER TABLE sign_runs ADD COLUMN error_code TEXT;

        CREATE TABLE sign_run_actions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          chat_run_id INTEGER NOT NULL REFERENCES sign_run_chats(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('send_text', 'click_keyboard_by_text')),
          result_status TEXT NOT NULL CHECK (
            result_status IN ('success', 'failed', 'cancelled', 'unknown')
          ),
          started_at TEXT NOT NULL,
          finished_at TEXT NOT NULL,
          error_code TEXT,
          UNIQUE (chat_run_id, position)
        );

        CREATE INDEX sign_run_chats_chat_run_idx ON sign_run_chats(chat_id, run_id);
        CREATE INDEX sign_run_actions_chat_position_idx
          ON sign_run_actions(chat_run_id, position);
      `);
      this.db.pragma("user_version = 2");
    });
    migrate();
  }

  private importLegacyState(statePath: string): void {
    const existing = this.db
      .prepare("SELECT singleton FROM sign_state WHERE singleton = 1")
      .get();
    if (existing) {
      return;
    }

    let state = emptyState();
    if (fs.existsSync(statePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(statePath, "utf8")) as Partial<SignState>;
        state = {
          last_signed_date:
            typeof raw.last_signed_date === "string" ? raw.last_signed_date : null,
          last_signed_at:
            typeof raw.last_signed_at === "string" && !Number.isNaN(Date.parse(raw.last_signed_at))
              ? raw.last_signed_at
              : null,
        };
      } catch {
        console.warn(`Could not import legacy sign state from ${statePath}; starting with empty state.`);
      }
    }

    this.db
      .prepare(
        "INSERT INTO sign_state (singleton, last_signed_date, last_signed_at) VALUES (1, ?, ?)",
      )
      .run(state.last_signed_date, state.last_signed_at);
  }

  load(): SignState {
    const row = this.db
      .prepare(
        "SELECT last_signed_date, last_signed_at FROM sign_state WHERE singleton = 1",
      )
      .get() as Pick<SignState, "last_signed_date" | "last_signed_at"> | undefined;
    return row ?? emptyState();
  }

  markSigned(at: Date, timezone?: string): void {
    this.db
      .prepare(
        `UPDATE sign_state
         SET last_signed_date = ?, last_signed_at = ?
         WHERE singleton = 1`,
      )
      .run(formatLocalDateString(at, timezone), toIsoString(at));
  }

  beginRun(startedAt: Date, trigger: SignRunTrigger): number {
    const result = this.db
      .prepare(
        "INSERT INTO sign_runs (started_at, trigger, execution_status) VALUES (?, ?, 'running')",
      )
      .run(toIsoString(startedAt), trigger);
    return Number(result.lastInsertRowid);
  }

  recordChat(
    runId: number,
    result: SignChatResult,
    startedAt: Date,
    finishedAt: Date,
  ): void {
    const writeChat = this.db.transaction(() => {
      const chatRow = this.db
        .prepare(
          `INSERT INTO sign_run_chats
            (run_id, chat_id, chat_name, position, started_at, finished_at,
             action_status, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          runId,
          String(result.chatId),
          result.chatName ?? null,
          result.position,
          toIsoString(startedAt),
          toIsoString(finishedAt),
          result.success ? "success" : "failed",
          summarizeErrors(result),
        );
      const chatRunId = Number(chatRow.lastInsertRowid);
      const insertAction = this.db
        .prepare(
          "INSERT INTO sign_run_actions " +
            "(chat_run_id, position, type, result_status, started_at, finished_at, error_code) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
      for (const [position, action] of result.actions.entries()) {
        insertAction.run(
          chatRunId,
          position,
          action.action.type,
          action.status ?? (action.success ? "success" : "failed"),
          toIsoString(action.startedAt ?? startedAt),
          toIsoString(action.finishedAt ?? finishedAt),
          action.errorCode ?? actionErrorCode(action.error),
        );
      }
      const insertReply = this.db.prepare(
        `INSERT INTO sign_run_replies
          (chat_run_id, sent_message_id, message_id, received_at, sender_id,
           sender_name, sender_type, reply_to_message_id, relation, text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const reply of result.replies) {
        insertReply.run(
          chatRunId,
          reply.sentMessageId,
          reply.messageId,
          toIsoString(reply.receivedAt),
          reply.senderId,
          reply.senderName.slice(0, 256),
          reply.senderType,
          reply.replyToMessageId,
          reply.relation,
          reply.text.slice(0, 2_000),
        );
      }
    });
    writeChat();
  }

  finishRun(
    runId: number,
    result: SignRunResult,
    finishedAt: Date,
    options: { advanceCheckpoint?: boolean } = {},
  ): void {
    const finish = this.db.transaction(() => {
      const run = this.db
        .prepare("SELECT started_at FROM sign_runs WHERE id = ?")
        .get(runId) as { started_at: string } | undefined;
      if (!run) {
        throw new Error(`Unknown sign run: ${runId}`);
      }

      const succeededChats = result.chats.filter((chat) => chat.success).length;
      const executionStatus: SignExecutionStatus = result.success
        ? "success"
        : succeededChats > 0
          ? "partial"
          : "failed";
      this.db
        .prepare(
          "UPDATE sign_runs SET finished_at = ?, execution_status = ?, " +
            "termination_reason = ?, error_code = ? WHERE id = ?",
        )
        .run(
          toIsoString(finishedAt),
          executionStatus,
          result.terminationReason ?? null,
          result.errorCode ?? null,
          runId,
        );

      if (result.success && options.advanceCheckpoint !== false) {
        const startedAt = new Date(run.started_at);
        this.db
          .prepare(
            `UPDATE sign_state
             SET last_signed_date = ?, last_signed_at = ?
             WHERE singleton = 1`,
          )
          .run(formatLocalDateString(startedAt, result.timezone), run.started_at);
      }
    });
    finish();
  }

  listRuns(limit: number): SignHistoryRun[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("History limit must be an integer from 1 to 100.");
    }
    const runs = this.db
      .prepare(
        `SELECT id, started_at, finished_at, trigger, execution_status,
                termination_reason, error_code
         FROM sign_runs ORDER BY started_at DESC, id DESC LIMIT ?`,
      )
      .all(limit) as RunRow[];

    return runs.map((run) => {
      const chats = this.db
        .prepare(
          `SELECT id, chat_id, chat_name, position, started_at, finished_at,
                  action_status, confirmation_status, error
           FROM sign_run_chats WHERE run_id = ? ORDER BY position`,
        )
        .all(run.id) as ChatRow[];
      return {
        id: run.id,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        trigger: run.trigger,
        executionStatus: run.execution_status,
        terminationReason: run.termination_reason,
        errorCode: run.error_code,
        chats: chats.map((chat) => this.readHistoryChat(chat)),
      };
    });
  }

  getRun(runId: number): SignHistoryRun | null {
    const run = this.db
      .prepare(
        `SELECT id, started_at, finished_at, trigger, execution_status,
                termination_reason, error_code
         FROM sign_runs WHERE id = ?`,
      )
      .get(runId) as RunRow | undefined;
    if (!run) return null;

    const chats = this.db
      .prepare(
        `SELECT id, chat_id, chat_name, position, started_at, finished_at,
                action_status, confirmation_status, error
         FROM sign_run_chats WHERE run_id = ? ORDER BY position`,
      )
      .all(runId) as ChatRow[];
    return {
      id: run.id,
      startedAt: run.started_at,
      finishedAt: run.finished_at,
      trigger: run.trigger,
      executionStatus: run.execution_status,
      terminationReason: run.termination_reason,
      errorCode: run.error_code,
      chats: chats.map((chat) => this.readHistoryChat(chat)),
    };
  }

  queryRuns(filter: RunFilter = {}): SignHistoryPage {
    const limit = filter.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error("History page size must be an integer from 1 to 500.");
    }

    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (filter.from) {
      clauses.push("started_at >= ?");
      parameters.push(toIsoString(filter.from));
    }
    if (filter.to) {
      clauses.push("started_at < ?");
      parameters.push(toIsoString(filter.to));
    }
    if (filter.status) {
      clauses.push("execution_status = ?");
      parameters.push(filter.status);
    }
    if (filter.trigger) {
      clauses.push("trigger = ?");
      parameters.push(filter.trigger);
    }
    if (filter.chatId) {
      clauses.push(
        "EXISTS (SELECT 1 FROM sign_run_chats c WHERE c.run_id = sign_runs.id AND c.chat_id = ?)",
      );
      parameters.push(filter.chatId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM sign_runs ${where}`)
      .get(...parameters) as { total: number };

    const pageClauses = [...clauses];
    const pageParameters = [...parameters];
    if (filter.cursor) {
      pageClauses.push(
        "(started_at < ? OR (started_at = ? AND id < ?))",
      );
      pageParameters.push(
        filter.cursor.startedAt,
        filter.cursor.startedAt,
        filter.cursor.id,
      );
    }
    const pageWhere = pageClauses.length > 0
      ? `WHERE ${pageClauses.join(" AND ")}`
      : "";
    const rows = this.db
      .prepare(
        `SELECT id, started_at, finished_at, trigger, execution_status,
                termination_reason, error_code,
                (SELECT COUNT(*) FROM sign_run_chats c WHERE c.run_id = sign_runs.id)
                  AS chat_count,
                (SELECT COUNT(*) FROM sign_run_chats c
                 WHERE c.run_id = sign_runs.id AND c.action_status = 'success')
                  AS successful_chats,
                (SELECT COUNT(*) FROM sign_run_chats c
                 WHERE c.run_id = sign_runs.id AND c.action_status = 'failed')
                  AS failed_chats
         FROM sign_runs ${pageWhere}
         ORDER BY started_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...pageParameters, limit + 1) as PageRunRow[];
    const hasMore = rows.length > limit;
    const selectedRows = rows.slice(0, limit);
    const lastRun = selectedRows.at(-1);

    return {
      runs: selectedRows.map((run) => ({
        id: run.id,
        startedAt: run.started_at,
        finishedAt: run.finished_at,
        trigger: run.trigger,
        executionStatus: run.execution_status,
        terminationReason: run.termination_reason,
        errorCode: run.error_code,
        chatCount: run.chat_count,
        successfulChats: run.successful_chats,
        failedChats: run.failed_chats,
      })),
      total: totalRow.total,
      nextCursor:
        hasMore && lastRun
          ? { startedAt: lastRun.started_at, id: lastRun.id }
          : null,
    };
  }

  getDailyStats(filter: DailyHistoryStatFilter = {}): DailyHistoryStat[] {
    const timezone =
      filter.timezone ??
      process.env.TZ ??
      Intl.DateTimeFormat().resolvedOptions().timeZone;
    const joinParameters: string[] = [];
    const conditions: string[] = [];
    const parameters: string[] = [];
    let chatJoin = "";

    if (filter.chatId) {
      chatJoin = " AND c.chat_id = ?";
      joinParameters.push(filter.chatId);
      conditions.push(
        "EXISTS (SELECT 1 FROM sign_run_chats selected WHERE selected.run_id = r.id AND selected.chat_id = ?)",
      );
      parameters.push(filter.chatId);
    }
    if (filter.from) {
      conditions.push("r.started_at >= ?");
      parameters.push(toIsoString(filter.from));
    }
    if (filter.to) {
      conditions.push("r.started_at < ?");
      parameters.push(toIsoString(filter.to));
    }

    const where = conditions.length > 0
      ? `WHERE ${conditions.join(" AND ")}`
      : "";
    const rows = this.db
      .prepare(
        `SELECT r.id AS run_id, r.started_at, r.execution_status,
                r.termination_reason,
                c.id AS chat_run_id, c.action_status,
                a.id AS action_id, a.result_status
         FROM sign_runs r
         LEFT JOIN sign_run_chats c ON c.run_id = r.id${chatJoin}
         LEFT JOIN sign_run_actions a ON a.chat_run_id = c.id
         ${where}
         ORDER BY r.started_at, r.id, c.position, a.position`,
      )
      .all(...joinParameters, ...parameters) as DailyStatRow[];
    const byDate = new Map<string, DailyStatAccumulator>();

    for (const row of rows) {
      const date = formatLocalDateString(new Date(row.started_at), timezone);
      let stat = byDate.get(date);
      if (!stat) {
        stat = {
          date,
          totalRuns: 0,
          successfulRuns: 0,
          partialRuns: 0,
          failedRuns: 0,
          cancelledRuns: 0,
          interruptedRuns: 0,
          successfulChats: 0,
          failedChats: 0,
          successfulActions: 0,
          failedActions: 0,
          runsSeen: new Set(),
          chatsSeen: new Set(),
          actionsSeen: new Set(),
        };
        byDate.set(date, stat);
      }

      if (!stat.runsSeen.has(row.run_id)) {
        stat.runsSeen.add(row.run_id);
        stat.totalRuns += 1;
        if (row.termination_reason === "cancelled") {
          stat.cancelledRuns += 1;
        } else if (row.termination_reason === "interrupted") {
          stat.interruptedRuns += 1;
        } else if (row.execution_status === "success") {
          stat.successfulRuns += 1;
        } else if (row.execution_status === "partial") {
          stat.partialRuns += 1;
        } else if (row.execution_status === "failed") {
          stat.failedRuns += 1;
        }
      }
      if (row.chat_run_id !== null && !stat.chatsSeen.has(row.chat_run_id)) {
        stat.chatsSeen.add(row.chat_run_id);
        if (row.action_status === "success") stat.successfulChats += 1;
        if (row.action_status === "failed") stat.failedChats += 1;
      }
      if (row.action_id !== null && !stat.actionsSeen.has(row.action_id)) {
        stat.actionsSeen.add(row.action_id);
        if (row.result_status === "success") stat.successfulActions += 1;
        if (row.result_status === "failed") stat.failedActions += 1;
      }
    }

    return [...byDate.values()]
      .sort((left, right) => left.date.localeCompare(right.date))
      .map(({ runsSeen: _runs, chatsSeen: _chats, actionsSeen: _actions, ...stat }) => stat);
  }

  getChatStatuses(chatIds: string[], at: Date, timezone?: string): ChatRunStatus[] {
    const today = formatLocalDateString(at, timezone);
    const latest = this.db.prepare(
      `SELECT c.chat_id, c.id AS chat_run_id, r.id AS run_id, r.execution_status,
              c.action_status, c.confirmation_status, c.error, c.finished_at
       FROM sign_run_chats c
       JOIN sign_runs r ON r.id = c.run_id
       WHERE c.chat_id = ?
       ORDER BY c.finished_at DESC, c.id DESC
       LIMIT 1`,
    );
    const latestReply = this.db.prepare(
      `SELECT text, sender_name, sender_type, received_at
       FROM sign_run_replies WHERE chat_run_id = ?
       ORDER BY received_at DESC, id DESC LIMIT 1`,
    );
    return chatIds.map((chatId) => {
      const row = latest.get(chatId) as {
        chat_id: string;
        chat_run_id: number;
        run_id: number;
        execution_status: SignExecutionStatus;
        action_status: "success" | "failed";
        confirmation_status: "unverified";
        error: string | null;
        finished_at: string;
      } | undefined;
      if (!row) {
        return {
          chatId,
          runId: null,
          executionStatus: null,
          actionStatus: null,
          confirmationStatus: null,
          error: null,
          latestReply: null,
          finishedAt: null,
          executedToday: false,
        };
      }
      const reply = latestReply.get(row.chat_run_id) as {
        text: string;
        sender_name: string;
        sender_type: SignReplySenderType;
        received_at: string;
      } | undefined;
      return {
        chatId,
        runId: row.run_id,
        executionStatus: row.execution_status,
        actionStatus: row.action_status,
        confirmationStatus: row.confirmation_status,
        error: row.error,
        latestReply: reply
          ? { text: reply.text, senderName: reply.sender_name, senderType: reply.sender_type, receivedAt: reply.received_at }
          : null,
        finishedAt: row.finished_at,
        executedToday: formatLocalDateString(new Date(row.finished_at), timezone) === today,
      };
    });
  }

  getLatestFailedChatIds(): string[] {
    const rows = this.db
      .prepare(
        `SELECT c.chat_id
         FROM sign_run_chats c
         WHERE c.run_id = (SELECT id FROM sign_runs ORDER BY started_at DESC, id DESC LIMIT 1)
           AND c.action_status = 'failed'
         ORDER BY c.position`,
      )
      .all() as Array<{ chat_id: string }>;
    return rows.map((row) => row.chat_id);
  }

  recoverInterruptedRuns(at: Date): number {
    const recovered = this.db
      .prepare(
        "UPDATE sign_runs " +
          "SET finished_at = ?, execution_status = 'failed', " +
          "termination_reason = 'interrupted', error_code = 'PROCESS_INTERRUPTED' " +
          "WHERE execution_status = 'running' AND termination_reason IS NULL",
      )
      .run(toIsoString(at));
    return recovered.changes;
  }

  private readHistoryChat(chat: ChatRow): SignHistoryChat {
    const actions = this.db
      .prepare(
        `SELECT position, type, result_status, started_at, finished_at, error_code
         FROM sign_run_actions WHERE chat_run_id = ? ORDER BY position`,
      )
      .all(chat.id) as ActionRow[];
    const replies = this.db
      .prepare(
        `SELECT sent_message_id, message_id, received_at, sender_id,
                sender_name, sender_type, reply_to_message_id, relation, text
         FROM sign_run_replies WHERE chat_run_id = ? ORDER BY received_at`,
      )
      .all(chat.id) as ReplyRow[];
    return {
      chatId: chat.chat_id,
      chatName: chat.chat_name,
      position: chat.position,
      startedAt: chat.started_at,
      finishedAt: chat.finished_at,
      actionStatus: chat.action_status,
      confirmationStatus: chat.confirmation_status,
      error: chat.error,
      actions: actions.map((action) => ({
        position: action.position,
        type: action.type,
        resultStatus: action.result_status,
        startedAt: action.started_at,
        finishedAt: action.finished_at,
        errorCode: action.error_code,
      })),
      replies: replies.map((reply) => ({
        sentMessageId: reply.sent_message_id,
        messageId: reply.message_id,
        receivedAt: reply.received_at,
        senderId: reply.sender_id,
        senderName: reply.sender_name,
        senderType: reply.sender_type,
        replyToMessageId: reply.reply_to_message_id,
        relation: reply.relation,
        text: reply.text,
      })),
    };
  }

  clearHistory(): void {
    this.db.prepare("DELETE FROM sign_runs").run();
  }

  resetCheckpoint(): void {
    this.db
      .prepare(
        "UPDATE sign_state SET last_signed_date = NULL, last_signed_at = NULL WHERE singleton = 1",
      )
      .run();
  }

  close(): void {
    this.db.close();
  }
}
