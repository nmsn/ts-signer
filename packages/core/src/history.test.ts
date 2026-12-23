import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { acquireWorkdirLock } from "./lock.js";
import { workdirPaths } from "./paths.js";
import { SqliteSignRecordStore } from "./store.js";

const workdirs: string[] = [];

afterEach(() => {
  for (const workdir of workdirs.splice(0)) {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

describe("SqliteSignRecordStore history maintenance", () => {
  it("clears run details while preserving the scheduling checkpoint", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: true,
      actions: [{ action: { type: "send_text" as const, text: "签到" }, success: true }],
      replies: [{
        sentMessageId: 100,
        messageId: 101,
        receivedAt: startedAt,
        senderId: 1,
        senderName: "Fixture bot",
        senderType: "bot" as const,
        replyToMessageId: 100,
        relation: "direct_reply" as const,
        text: "签到成功",
      }],
    };

    try {
      const runId = store.beginRun(startedAt, "manual");
      store.recordChat(runId, chat, startedAt, startedAt);
      store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, startedAt);
      const checkpoint = store.load();

      store.clearHistory();

      expect(store.listRuns(20)).toEqual([]);
      expect(store.load()).toEqual(checkpoint);
    } finally {
      store.close();
    }
  });

  it("resets the scheduling checkpoint while preserving run history", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };

    try {
      const runId = store.beginRun(startedAt, "manual");
      store.recordChat(runId, chat, startedAt, startedAt);
      store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, startedAt);

      store.resetCheckpoint();

      expect(store.listRuns(20)).toHaveLength(1);
      expect(store.load()).toEqual({
        last_signed_date: null,
        last_signed_at: null,
      });
    } finally {
      store.close();
    }
  });

  it("returns per-action outcomes and safe error codes from run history", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-action-history-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const finishedAt = new Date("2026-12-17T08:00:05.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: false,
      actions: [
        {
          action: { type: "send_text" as const, text: "签到" },
          success: true,
          startedAt: new Date("2026-12-17T08:00:01.000Z"),
          finishedAt: new Date("2026-12-17T08:00:02.000Z"),
        },
        {
          action: { type: "click_keyboard_by_text" as const, text: "签到" },
          success: false,
          startedAt: new Date("2026-12-17T08:00:03.000Z"),
          finishedAt: new Date("2026-12-17T08:00:04.000Z"),
          error: 'No callback button containing "签到" found',
        },
      ],
      replies: [],
    };

    try {
      const runId = store.beginRun(startedAt, "manual");
      store.recordChat(runId, chat, startedAt, finishedAt);
      store.finishRun(runId, { skipped: false, success: false, chats: [chat] }, finishedAt);

      expect(store.getRun(runId)?.chats[0].actions).toEqual([
        {
          position: 0,
          type: "send_text",
          resultStatus: "success",
          startedAt: "2026-12-17T08:00:01.000Z",
          finishedAt: "2026-12-17T08:00:02.000Z",
          errorCode: null,
        },
        {
          position: 1,
          type: "click_keyboard_by_text",
          resultStatus: "failed",
          startedAt: "2026-12-17T08:00:03.000Z",
          finishedAt: "2026-12-17T08:00:04.000Z",
          errorCode: "BUTTON_TIMEOUT",
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("pages runs with a stable cursor when timestamps are equal", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-page-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };

    try {
      for (let index = 0; index < 4; index += 1) {
        const runId = store.beginRun(startedAt, "manual");
        store.recordChat(runId, chat, startedAt, startedAt);
        store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, startedAt);
      }

      const firstPage = store.queryRuns({ limit: 2 });
      const secondPage = store.queryRuns({
        limit: 2,
        cursor: firstPage.nextCursor ?? undefined,
      });

      expect(firstPage.runs.map((run) => run.id)).toEqual([4, 3]);
      expect(firstPage.total).toBe(4);
      expect(firstPage.nextCursor).toEqual({
        startedAt: startedAt.toISOString(),
        id: 3,
      });
      expect(secondPage.runs.map((run) => run.id)).toEqual([2, 1]);
      expect(secondPage.total).toBe(4);
      expect(secondPage.nextCursor).toBeNull();
    } finally {
      store.close();
    }
  });

  it("filters run summaries by date, chat, status, and trigger", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-filter-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const beforeRange = new Date("2026-12-16T23:59:59.000Z");
    const inRange = new Date("2026-12-17T08:00:00.000Z");
    const outsideChat = {
      chatId: "-1001111111111",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };
    const partialChat = {
      chatId: "-1002222222222",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };
    const failedChat = {
      chatId: "-1002222222222",
      position: 1,
      success: false,
      actions: [],
      replies: [],
    };

    try {
      const oldRun = store.beginRun(beforeRange, "manual");
      store.recordChat(oldRun, outsideChat, beforeRange, beforeRange);
      store.finishRun(oldRun, { skipped: false, success: true, chats: [outsideChat] }, beforeRange);

      const partialRun = store.beginRun(inRange, "manual");
      store.recordChat(partialRun, partialChat, inRange, inRange);
      store.recordChat(partialRun, failedChat, inRange, inRange);
      store.finishRun(partialRun, { skipped: false, success: false, chats: [partialChat, failedChat] }, inRange);

      const page = store.queryRuns({
        from: new Date("2026-12-17T00:00:00.000Z"),
        to: new Date("2026-12-18T00:00:00.000Z"),
        chatId: "-1002222222222",
        status: "partial",
        trigger: "manual",
      });

      expect(page.total).toBe(1);
      expect(page.runs).toMatchObject([
        {
          id: partialRun,
          chatCount: 2,
          successfulChats: 1,
          failedChats: 1,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("groups daily run and action totals using the requested timezone", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-daily-stats-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const chats = [
      {
        chatId: "-1001111111111",
        position: 0,
        success: true,
        actions: [
          { action: { type: "send_text" as const, text: "签到" }, success: true },
        ],
        replies: [],
      },
      {
        chatId: "-1002222222222",
        position: 0,
        success: false,
        actions: [
          {
            action: { type: "click_keyboard_by_text" as const, text: "签到" },
            success: false,
            error: "No callback button found",
          },
        ],
        replies: [],
      },
    ];

    try {
      const firstDayRuns = [
        { at: new Date("2026-12-16T23:30:00.000Z"), chat: chats[0] },
        { at: new Date("2026-12-17T00:30:00.000Z"), chat: chats[1] },
      ];
      for (const { at, chat } of firstDayRuns) {
        const runId = store.beginRun(at, "manual");
        store.recordChat(runId, chat, at, at);
        store.finishRun(runId, { skipped: false, success: chat.success, chats: [chat] }, at);
      }
      const nextDayAt = new Date("2026-12-17T18:30:00.000Z");
      const nextDayRunId = store.beginRun(nextDayAt, "scheduled");
      store.recordChat(nextDayRunId, chats[0], nextDayAt, nextDayAt);
      store.finishRun(
        nextDayRunId,
        { skipped: false, success: true, chats: [chats[0]] },
        nextDayAt,
      );

      expect(
        store.getDailyStats({
          from: new Date("2026-12-16T00:00:00.000Z"),
          to: new Date("2026-12-18T00:00:00.000Z"),
          timezone: "Asia/Shanghai",
        }),
      ).toEqual([
        {
          date: "2026-12-17",
          totalRuns: 2,
          successfulRuns: 1,
          partialRuns: 0,
          failedRuns: 1,
          cancelledRuns: 0,
          interruptedRuns: 0,
          successfulChats: 1,
          failedChats: 1,
          successfulActions: 1,
          failedActions: 1,
        },
        {
          date: "2026-12-18",
          totalRuns: 1,
          successfulRuns: 1,
          partialRuns: 0,
          failedRuns: 0,
          cancelledRuns: 0,
          interruptedRuns: 0,
          successfulChats: 1,
          failedChats: 0,
          successfulActions: 1,
          failedActions: 0,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("reports cancelled runs separately from failed runs in daily totals", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-cancelled-stats-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: false,
      actions: [{
        action: { type: "send_text" as const, text: "签到" },
        success: false,
        status: "cancelled" as const,
        errorCode: "RUN_CANCELLED",
        startedAt,
        finishedAt: startedAt,
      }],
      replies: [],
    };

    try {
      const runId = store.beginRun(startedAt, "manual");
      store.recordChat(runId, chat, startedAt, startedAt);
      store.finishRun(
        runId,
        {
          skipped: false,
          success: false,
          terminationReason: "cancelled",
          errorCode: "RUN_CANCELLED",
          chats: [chat],
        },
        startedAt,
      );

      expect(
        store.getDailyStats({
          from: new Date("2026-12-17T00:00:00.000Z"),
          to: new Date("2026-12-18T00:00:00.000Z"),
          timezone: "UTC",
        }),
      ).toMatchObject([
        {
          date: "2026-12-17",
          totalRuns: 1,
          failedRuns: 0,
          cancelledRuns: 1,
          interruptedRuns: 0,
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("opens a v1 history database and keeps its run and checkpoint readable", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-v1-"));
    workdirs.push(workdir);
    const database = new Database(workdirPaths(workdir).history);
    const fixturePath = new URL("../test/fixtures/history-v1.sql", import.meta.url);
    database.exec(fs.readFileSync(fixturePath, "utf8"));
    database.close();

    const store = new SqliteSignRecordStore(workdir);
    try {
      const run = store.getRun(7);

      expect(run?.startedAt).toBe("2026-12-16T08:00:00.000Z");
      expect(run?.executionStatus).toBe("success");
      expect(run?.terminationReason).toBeNull();
      expect(run?.chats[0].chatName).toBe("Fixture group");
      expect(run?.chats[0].actions).toEqual([]);
      expect(store.load()).toEqual({
        last_signed_date: "2026-12-16",
        last_signed_at: "2026-12-16T08:00:00.000Z",
      });
    } finally {
      store.close();
    }
  });

  it("requires a profile write lock before opening a v1 database for upgrade", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-readonly-"));
    workdirs.push(workdir);
    const database = new Database(workdirPaths(workdir).history);
    const fixturePath = new URL("../test/fixtures/history-v1.sql", import.meta.url);
    database.exec(fs.readFileSync(fixturePath, "utf8"));
    database.close();

    expect(
      () => new SqliteSignRecordStore(workdir, { readOnly: true }),
    ).toThrowError(
      expect.objectContaining({ code: "HISTORY_WRITE_LOCK_REQUIRED" }),
    );
  });

  it("keeps a readable v1 backup before migrating the history database", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-backup-"));
    workdirs.push(workdir);
    const database = new Database(workdirPaths(workdir).history);
    database.exec(fs.readFileSync(
      new URL("../test/fixtures/history-v1.sql", import.meta.url),
      "utf8",
    ));
    database.close();

    const store = new SqliteSignRecordStore(workdir);
    store.close();

    const backupPath = path.join(workdir, "history.sqlite-v1.bak");
    expect(fs.existsSync(backupPath)).toBe(true);
    const backup = new Database(backupPath, { readonly: true });
    try {
      expect(backup.pragma("user_version", { simple: true })).toBe(1);
      expect(backup.prepare("SELECT id FROM sign_runs").all()).toEqual([{ id: 7 }]);
    } finally {
      backup.close();
    }
  });

  it("refuses to open a history database written by a newer version", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-future-"));
    workdirs.push(workdir);
    const database = new Database(workdirPaths(workdir).history);
    database.pragma("user_version = 3");
    database.close();

    expect(() => new SqliteSignRecordStore(workdir)).toThrowError(
      /Unsupported history database version: 3/,
    );
  });

  it("marks unfinished runs as interrupted when recovery holds the write lock", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-recovery-"));
    workdirs.push(workdir);
    const database = new Database(workdirPaths(workdir).history);
    const fixturePath = new URL("../test/fixtures/history-v1.sql", import.meta.url);
    database.exec(fs.readFileSync(fixturePath, "utf8"));
    database
      .prepare(
        "INSERT INTO sign_runs (id, started_at, trigger, execution_status) VALUES (8, ?, 'scheduled', 'running')",
      )
      .run("2026-12-17T08:00:00.000Z");
    database.close();
    const store = new SqliteSignRecordStore(workdir);
    const recoveredAt = new Date("2026-12-18T09:00:00.000Z");

    try {
      expect(store.recoverInterruptedRuns(recoveredAt)).toBe(1);
      expect(store.getRun(8)).toMatchObject({
        executionStatus: "failed",
        terminationReason: "interrupted",
        errorCode: "PROCESS_INTERRUPTED",
        finishedAt: recoveredAt.toISOString(),
      });
      expect(store.getRun(7)?.executionStatus).toBe("success");
    } finally {
      store.close();
    }
  });

  it("reads a current history database while another process owns the profile lock", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-history-reader-"));
    workdirs.push(workdir);
    const writer = new SqliteSignRecordStore(workdir);
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };
    const runId = writer.beginRun(startedAt, "manual");
    writer.recordChat(runId, chat, startedAt, startedAt);
    writer.finishRun(runId, { skipped: false, success: true, chats: [chat] }, startedAt);
    writer.close();
    const release = acquireWorkdirLock(workdir);
    const reader = new SqliteSignRecordStore(workdir, { readOnly: true });
    try {
      expect(reader.getRun(runId)?.chats[0].chatId).toBe(chat.chatId);
      expect(() => reader.resetCheckpoint()).toThrow();
    } finally {
      reader.close();
      release();
    }
  });
});

describe("SqliteSignRecordStore chat status", () => {
  it("returns the latest run result for each requested chat", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-chat-status-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const older = new Date("2026-12-17T08:00:00.000Z");
    const newer = new Date("2026-12-18T08:00:00.000Z");

    try {
      const firstRun = store.beginRun(older, "scheduled");
      store.recordChat(firstRun, { chatId: "-1001", position: 0, success: true, actions: [], replies: [] }, older, older);
      store.recordChat(firstRun, { chatId: "-1002", position: 1, success: false, actions: [{ action: { type: "send_text" as const, text: "签到" }, success: false, error: "CHAT_WRITE_FORBIDDEN: not enough rights" }], replies: [{ sentMessageId: 1, messageId: 2, receivedAt: older, senderId: 9, senderName: "checkin_bot", senderType: "bot" as const, replyToMessageId: 1, relation: "direct_reply" as const, text: "签到失败：权限不足" }] }, older, older);
      store.finishRun(firstRun, { skipped: false, success: false, chats: [] }, older);

      const secondRun = store.beginRun(newer, "manual");
      store.recordChat(secondRun, { chatId: "-1001", position: 0, success: false, actions: [], replies: [] }, newer, newer);
      store.finishRun(secondRun, { skipped: false, success: false, chats: [] }, newer);

      const statuses = store.getChatStatuses(["-1001", "-1002", "-1003"], newer);

      expect(statuses).toEqual([
        {
          chatId: "-1001",
          runId: secondRun,
          executionStatus: "failed",
          actionStatus: "failed",
          confirmationStatus: "unverified",
          error: null,
          latestReply: null,
          finishedAt: newer.toISOString(),
          executedToday: true,
        },
        {
          chatId: "-1002",
          runId: firstRun,
          executionStatus: "failed",
          actionStatus: "failed",
          confirmationStatus: "unverified",
          error: "1. CHAT_WRITE_FORBIDDEN: not enough rights",
          latestReply: { text: "签到失败：权限不足", senderName: "checkin_bot", senderType: "bot", receivedAt: older.toISOString() },
          finishedAt: older.toISOString(),
          executedToday: false,
        },
        {
          chatId: "-1003",
          runId: null,
          executionStatus: null,
          actionStatus: null,
          confirmationStatus: null,
          error: null,
          latestReply: null,
          finishedAt: null,
          executedToday: false,
        },
      ]);
    } finally {
      store.close();
    }
  });
});

describe("SqliteSignRecordStore empty history files", () => {
  it("treats a zero-byte history database as not yet initialized when opened read-only", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-empty-history-"));
    workdirs.push(workdir);
    const paths = workdirPaths(workdir);
    fs.mkdirSync(paths.root, { recursive: true });
    fs.writeFileSync(paths.history, "");

    expect(() => new SqliteSignRecordStore(workdir, { readOnly: true })).toThrowError(
      expect.objectContaining({ code: "HISTORY_WRITE_LOCK_REQUIRED" }),
    );
  });

  it("initializes a zero-byte history database when opened for writing", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-empty-history-write-"));
    workdirs.push(workdir);
    const paths = workdirPaths(workdir);
    fs.mkdirSync(paths.root, { recursive: true });
    fs.writeFileSync(paths.history, "");

    const store = new SqliteSignRecordStore(workdir);
    try {
      expect(store.load()).toEqual({ last_signed_date: null, last_signed_at: null });
      expect(store.queryRuns({}).total).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("SqliteSignRecordStore action error codes", () => {
  it.each([
    ["CHAT_WRITE_FORBIDDEN: not enough rights", "CHAT_WRITE_FORBIDDEN"],
    ["CHANNEL_PRIVATE: channel is private", "CHANNEL_PRIVATE"],
    ["PEER_ID_INVALID", "PEER_ID_INVALID"],
    ["FLOOD_WAIT_42: too many requests", "FLOOD_WAIT"],
    ["No callback button containing \"签到\" found", "BUTTON_TIMEOUT"],
    ["connect ETIMEDOUT 149.154.167.51:443", "ETIMEDOUT"],
    ["socket hang up", "NETWORK_ERROR"],
    ["something totally unexpected happened", "ACTION_FAILED"],
  ])("maps %s to %s", (message, expected) => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-error-code-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const at = new Date("2026-12-18T01:00:00.000Z");
    try {
      const runId = store.beginRun(at, "manual");
      store.recordChat(runId, {
        chatId: "-1001",
        position: 0,
        success: false,
        actions: [{ action: { type: "send_text", text: "签到" }, success: false, error: message }],
        replies: [],
      }, at, at);
      store.finishRun(runId, { skipped: false, success: false, chats: [] }, at);
      expect(store.getRun(runId)?.chats[0].actions[0].errorCode).toBe(expected);
    } finally {
      store.close();
    }
  });
});

describe("SqliteSignRecordStore reruns", () => {
  it("finishes a run without advancing the checkpoint when requested", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-rerun-checkpoint-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const at = new Date("2026-12-20T08:00:00.000Z");
    try {
      const chat = {
        chatId: "-1001",
        position: 0,
        success: true,
        actions: [{ action: { type: "send_text" as const, text: "签到" }, success: true }],
        replies: [],
      };
      const runId = store.beginRun(at, "manual");
      store.recordChat(runId, chat, at, at);
      store.finishRun(
        runId,
        { skipped: false, success: true, chats: [chat] },
        at,
        { advanceCheckpoint: false },
      );

      expect(store.load()).toEqual({ last_signed_date: null, last_signed_at: null });
      expect(store.getRun(runId)).toMatchObject({ executionStatus: "success", trigger: "manual" });
    } finally {
      store.close();
    }
  });

  it("returns only failed chats from the latest run", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-latest-failed-"));
    workdirs.push(workdir);
    const store = new SqliteSignRecordStore(workdir);
    const at = new Date("2026-12-20T08:00:00.000Z");
    try {
      const older = store.beginRun(new Date("2026-12-19T08:00:00.000Z"), "scheduled");
      store.recordChat(older, { chatId: "-1001", position: 0, success: false, actions: [], replies: [] }, new Date("2026-12-19T08:00:00.000Z"), new Date("2026-12-19T08:00:00.000Z"));
      store.finishRun(older, { skipped: false, success: false, chats: [] }, new Date("2026-12-19T08:00:00.000Z"));
      const latest = store.beginRun(at, "manual");
      store.recordChat(latest, { chatId: "-1002", position: 0, success: false, actions: [], replies: [] }, at, at);
      store.recordChat(latest, { chatId: "-1003", position: 1, success: true, actions: [], replies: [] }, at, at);
      store.finishRun(latest, { skipped: false, success: false, chats: [] }, at);

      expect(store.getLatestFailedChatIds()).toEqual(["-1002"]);
    } finally {
      store.close();
    }
  });
});
