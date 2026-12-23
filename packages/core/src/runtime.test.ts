import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteSignRecordStore } from "./store.js";
import { acquireWorkdirLock } from "./lock.js";
import { workdirPaths } from "./paths.js";
import {
  SignerRuntime,
  type RuntimeConnection,
  type SignerRuntimeEvent,
} from "./runtime.js";
import type { SignerConfig } from "./config.js";
import type { TelegramBridge } from "./signer.js";

const workdirs: string[] = [];

function testConnection(
  bridge: TelegramBridge,
  close: () => Promise<void> = async () => {},
): RuntimeConnection {
  return {
    account: {
      id: "42",
      displayName: "Fixture account",
      username: null,
      isBot: false,
    },
    bridge,
    listDialogs: async () => [],
    listDialogPage: async () => ({ dialogs: [], nextCursor: null }),
    resolveChat: async (target) => ({
      id: typeof target === "number" ? target : 0,
      name: String(target),
      type: "user",
    }),
    close,
  };
}

afterEach(() => {
  for (const workdir of workdirs.splice(0)) {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

describe("SignerRuntime", () => {
  it("waits for replies using the configured global timeout", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-reply-"));
    workdirs.push(workdir);
    const now = new Date("2026-12-17T08:00:00.000Z");
    const watched: number[] = [];
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() { return { messageId: 42 }; },
      async deleteMessages() {},
      async waitForIncoming() { return []; },
      watchIncoming(_chatId, timeoutMs) {
        watched.push(timeoutMs);
        return { result: Promise.resolve([]), cancel() {} };
      },
      async clickCallback() {},
    };
    const config: SignerConfig = {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      reply_timeout_seconds: 120,
      chats: [{ chat_id: "@daily_bot", enabled: true, delete_after: null, action_interval: 0, actions: [{ type: "send_text", text: "签到" }] }],
    };
    const runtime = new SignerRuntime({ workdir, config, getNow: () => now, connect: async () => testConnection(bridge) });
    try {
      const handle = await runtime.runOnce();
      await handle.result;
      expect(watched).toEqual([120_000]);
    } finally {
      await runtime.close();
    }
  });
});

describe("SignerRuntime", () => {
  it("runs one manual round, publishes events, and holds the profile lock until close", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-"));
    workdirs.push(workdir);
    const now = new Date("2026-12-17T08:00:00.000Z");
    const sent: string[] = [];
    let connectionClosed = false;
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText(_chatId, text) {
        sent.push(text);
        return { messageId: 42 };
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const config: SignerConfig = {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [
        {
          chat_id: "@daily_bot",
          enabled: true,
          delete_after: null,
          action_interval: 0,
          actions: [{ type: "send_text", text: "签到" }],
        },
      ],
    };
    const runtime = new SignerRuntime({
      workdir,
      config,
      getNow: () => now,
      connect: async () =>
        testConnection(bridge, async () => {
          connectionClosed = true;
        }),
    });
    const events: Array<{ type: string; runId?: number }> = [];
    const unsubscribe = runtime.subscribe((event) => {
      events.push(event);
    });

    const handle = await runtime.runOnce();
    expect(handle.runId).toBe(1);
    const result = await handle.result;

    expect(result.success).toBe(true);
    expect(result.runId).toBe(1);
    expect(runtime.getStatus().account).toEqual({
      id: "42",
      displayName: "Fixture account",
      username: null,
      isBot: false,
    });
    expect(sent).toEqual(["签到"]);
    expect(
      events
        .filter((event) => event.type !== "runtime-status")
        .map((event) => event.type),
    ).toEqual([
      "run-started",
      "chat-started",
      "action-started",
      "action-finished",
      "chat-finished",
      "run-finished",
    ]);
    expect(
      events.filter((event) => event.type === "runtime-status").length,
    ).toBeGreaterThan(1);
    expect(runtime.getStatus().activeRun).toBeNull();
    expect(() => acquireWorkdirLock(workdir)).toThrowError(
      expect.objectContaining({ code: "WORKDIR_BUSY" }),
    );

    unsubscribe();
    await runtime.close();

    expect(connectionClosed).toBe(true);
    const release = acquireWorkdirLock(workdir);
    release();
    const store = new SqliteSignRecordStore(workdir);
    try {
      expect(store.getRun(1)?.chats[0].chatName).toBeNull();
      expect(store.load().last_signed_at).toBe(now.toISOString());
    } finally {
      store.close();
    }
  });

  it("releases the profile lock and publishes an error when connection setup fails", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-connect-error-"));
    workdirs.push(workdir);
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          {
            chat_id: "@daily_bot",
            enabled: true,
            delete_after: null,
            action_interval: 0,
            actions: [{ type: "send_text", text: "签到" }],
          },
        ],
      },
      connect: async () => {
        throw new Error("session invalid");
      },
    });
    const events: SignerRuntimeEvent[] = [];
    const unsubscribe = runtime.subscribe((event) => events.push(event));

    await expect(runtime.runOnce()).rejects.toThrow("session invalid");

    expect(runtime.getStatus().phase).toBe("error");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "runtime-error",
        code: "RUNTIME_ERROR",
      }),
    );
    const release = acquireWorkdirLock(workdir);
    release();
    unsubscribe();
    await runtime.close();
  });

  it("cancels the active run after the current action and records the termination", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-cancel-"));
    workdirs.push(workdir);
    const sent: string[] = [];
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText(_chatId, text) {
        sent.push(text);
        return { messageId: 42 };
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const config: SignerConfig = {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [
        {
          chat_id: "@daily_bot",
          enabled: true,
          delete_after: null,
          action_interval: 60,
          actions: [
            { type: "send_text", text: "签到" },
            { type: "send_text", text: "下一步" },
          ],
        },
      ],
    };
    const runtime = new SignerRuntime({
      workdir,
      config,
      connect: async () => testConnection(bridge),
    });
    let cancellationRequested: boolean | undefined;
    const unsubscribe = runtime.subscribe((event) => {
      if (event.type === "action-finished" && event.actionIndex === 0) {
        cancellationRequested = runtime.cancelRun(event.runId);
      }
    });

    const result = await (await runtime.runOnce()).result;
    unsubscribe();
    expect(cancellationRequested).toBe(true);
    expect(sent).toEqual(["签到"]);
    expect(result.terminationReason).toBe("cancelled");
    expect(result.success).toBe(false);

    await runtime.close();
    const store = new SqliteSignRecordStore(workdir);
    try {
      expect(store.getRun(result.runId ?? 0)?.terminationReason).toBe("cancelled");
    } finally {
      store.close();
    }
  });

  it("rejects a second manual round while a run is active", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-overlap-"));
    workdirs.push(workdir);
    let markActionStarted!: () => void;
    let releaseSend: ((result: { messageId: number }) => void) | undefined;
    const actionStarted = new Promise<void>((resolve) => {
      markActionStarted = resolve;
    });
    const bridge: TelegramBridge = {
      clearIncoming() {},
      sendText() {
        markActionStarted();
        return new Promise((resolve) => {
          releaseSend = resolve;
        });
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          {
            chat_id: "@daily_bot",
            enabled: true,
            delete_after: null,
            action_interval: 0,
            actions: [{ type: "send_text", text: "签到" }],
          },
        ],
      },
      connect: async () => testConnection(bridge),
    });
    const firstRun = runtime.runOnce();

    await actionStarted;
    await expect(runtime.runOnce()).rejects.toMatchObject({
      code: "RUN_IN_PROGRESS",
    });

    releaseSend?.({ messageId: 42 });
    const firstHandle = await firstRun;
    await firstHandle.result;
    await runtime.close();
  });

  it("reruns selected chats as a manual round without advancing the checkpoint", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-rerun-"));
    workdirs.push(workdir);
    const now = new Date("2026-12-20T08:00:00.000Z");
    const sent: string[] = [];
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText(chatId) { sent.push(String(chatId)); return { messageId: 42 }; },
      async deleteMessages() {},
      async waitForIncoming() { return []; },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          { chat_id: "-1001", enabled: true, delete_after: null, action_interval: 0, actions: [{ type: "send_text", text: "签到" }] },
          { chat_id: "-1002", enabled: true, delete_after: null, action_interval: 0, actions: [{ type: "send_text", text: "签到" }] },
        ],
      },
      getNow: () => now,
      connect: async () => testConnection(bridge),
    });
    try {
      const handle = await runtime.rerunChats(["-1002"]);
      const result = await handle.result;

      expect(sent).toEqual(["-1002"]);
      expect(result.runId).toBe(1);
      expect(result.chats).toHaveLength(1);
      const store = new SqliteSignRecordStore(workdir);
      try {
        expect(store.load()).toEqual({ last_signed_date: null, last_signed_at: null });
        expect(store.getRun(1)).toMatchObject({ trigger: "manual", executionStatus: "success" });
        expect(store.getLatestFailedChatIds()).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      await runtime.close();
    }
  });

  it("rejects a rerun while another round is active", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-rerun-busy-"));
    workdirs.push(workdir);
    let releaseSend: (() => void) | undefined;
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() {
        await new Promise<void>((resolve) => { releaseSend = resolve; });
        return { messageId: 42 };
      },
      async deleteMessages() {},
      async waitForIncoming() { return []; },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [{ chat_id: "-1001", enabled: true, delete_after: null, action_interval: 0, actions: [{ type: "send_text", text: "签到" }] }],
      },
      connect: async () => testConnection(bridge),
    });
    try {
      const first = await runtime.rerunChats(["-1001"]);
      await expect(runtime.rerunChats(["-1001"])).rejects.toMatchObject({ code: "RUN_IN_PROGRESS" });
      releaseSend?.();
      await first.result;
    } finally {
      releaseSend?.();
      await runtime.close();
    }
  });

  it("pauses without opening storage or Telegram when no chats are enabled", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-empty-"));
    workdirs.push(workdir);
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [],
      },
      connect: async () => {
        throw new Error("There are no chats to connect");
      },
    });

    await runtime.startScheduler();

    expect(runtime.getStatus().phase).toBe("paused");
    expect(runtime.getStatus().nextRunAt).toBeNull();
    expect(fs.existsSync(workdirPaths(workdir).history)).toBe(false);
    expect(await (await runtime.runOnce()).result).toMatchObject({
      skipped: true,
      skipReason: "no_enabled_chats",
    });

    await runtime.close();
  });

  it("lists dialogs through its active connection", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-dialogs-"));
    workdirs.push(workdir);
    const dialogs = [
      { id: 21, name: "Daily Sign Bot", type: "bot" as const, username: "daily_sign" },
    ];
    let connectionCount = 0;
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        chats: [],
      },
      connect: async () => {
        connectionCount += 1;
        return {
          bridge: {
            clearIncoming() {},
            async sendText() {
              return { messageId: 1 };
            },
            async deleteMessages() {},
            async waitForIncoming() {
              return [];
            },
            async clickCallback() {},
          },
          listDialogs: async () => dialogs,
          listDialogPage: async () => ({ dialogs, nextCursor: null }),
          resolveChat: async () => dialogs[0]!,
          close: async () => {},
        };
      },
    });

    try {
      await expect(runtime.listDialogs({ search: "@daily" })).resolves.toEqual(dialogs);
      await expect(runtime.listDialogs()).resolves.toEqual(dialogs);
      expect(connectionCount).toBe(1);
    } finally {
      await runtime.close();
    }
  });

  it("runs the startup check and reports the next cron time before stopping", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-schedule-"));
    workdirs.push(workdir);
    const now = new Date(2026, 11, 17, 8, 0, 1);
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() {
        return { messageId: 77 };
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const config: SignerConfig = {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [
        {
          chat_id: "@daily_bot",
          enabled: true,
          delete_after: null,
          action_interval: 0,
          actions: [{ type: "send_text", text: "签到" }],
        },
      ],
    };
    const runtime = new SignerRuntime({
      workdir,
      config,
      getNow: () => now,
      random: () => 0,
      sleep: async (_milliseconds, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
      connect: async () => testConnection(bridge),
    });
    const events: SignerRuntimeEvent[] = [];
    const unsubscribe = runtime.subscribe((event) => events.push(event));

    await runtime.startScheduler();
    await waitForNextRun(events);

    expect(events.some(
      (event) => event.type === "run-started" && event.trigger === "scheduled",
    )).toBe(true);
    expect(runtime.getStatus().nextRunAt).toEqual(
      new Date(2026, 11, 18, 8, 0, 0),
    );

    await runtime.stopScheduler();

    expect(runtime.getStatus().phase).toBe("idle");
    unsubscribe();
    await runtime.close();
  });

  it("waits for an active scheduled round before stopping the scheduler", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-stop-"));
    workdirs.push(workdir);
    const now = new Date(2026, 11, 17, 8, 0, 1);
    let markSendStarted!: () => void;
    let finishSend: ((result: { messageId: number }) => void) | undefined;
    const sendStarted = new Promise<void>((resolve) => {
      markSendStarted = resolve;
    });
    const bridge: TelegramBridge = {
      clearIncoming() {},
      sendText() {
        markSendStarted();
        return new Promise((resolve) => {
          finishSend = resolve;
        });
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          {
            chat_id: "@daily_bot",
            enabled: true,
            delete_after: null,
            action_interval: 0,
            actions: [{ type: "send_text", text: "签到" }],
          },
        ],
      },
      getNow: () => now,
      connect: async () => testConnection(bridge),
    });

    await runtime.startScheduler();
    await sendStarted;
    let stopped = false;
    const stopping = runtime.stopScheduler().then(() => {
      stopped = true;
    });
    await delay(20);
    expect(stopped).toBe(false);

    finishSend?.({ messageId: 5 });
    await stopping;

    expect(stopped).toBe(true);
    expect(runtime.getStatus().phase).toBe("idle");
    const run = runtime.getStatus().lastRun;
    expect(run?.success).toBe(true);
    await runtime.close();
  });

  it("recomputes the pending cron wait after configuration changes", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-reload-"));
    workdirs.push(workdir);
    const now = new Date(2026, 11, 17, 8, 1, 0);
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() {
        return { messageId: 88 };
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const config: SignerConfig = {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [
        {
          chat_id: "@daily_bot",
          enabled: true,
          delete_after: null,
          action_interval: 0,
          actions: [{ type: "send_text", text: "签到" }],
        },
      ],
    };
    const runtime = new SignerRuntime({
      workdir,
      config,
      getNow: () => now,
      random: () => 0,
      sleep: async (_milliseconds, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
      connect: async () => testConnection(bridge),
    });

    try {
      await runtime.startScheduler();
      await waitForNextRunAt(runtime, new Date(2026, 11, 18, 8, 0, 0));

      runtime.reloadConfig({ ...config, sign_at: "*/5 * * * *" });

      await waitForNextRunAt(runtime, new Date(2026, 11, 17, 8, 5, 0));
    } finally {
      await runtime.stopScheduler();
      await runtime.close();
    }
  });

  it("releases the profile lock when closed while the connection is opening", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-opening-"));
    workdirs.push(workdir);
    let markConnectStarted!: () => void;
    const connectStarted = new Promise<void>((resolve) => {
      markConnectStarted = resolve;
    });
    let releaseConnect!: () => void;
    let connectionClosed = false;
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() {
        return { messageId: 1 };
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: { version: 2, sign_at: "0 8 * * *", chats: [] },
      connect: async () => {
        markConnectStarted();
        await new Promise<void>((resolve) => {
          releaseConnect = resolve;
        });
        return testConnection(bridge, async () => {
          connectionClosed = true;
        });
      },
    });

    const opening = runtime.listDialogs();
    await connectStarted;
    const closing = runtime.close();
    releaseConnect();
    await Promise.allSettled([opening, closing]);

    expect(connectionClosed).toBe(true);
    expect(runtime.getStatus().account).toBeNull();
    const release = acquireWorkdirLock(workdir);
    release();
  });

  it("skips a scheduled round that collides with an active manual round", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-conflict-"));
    workdirs.push(workdir);
    const now = new Date(2026, 11, 17, 8, 0, 1);
    let sendCount = 0;
    let releaseSend: ((result: { messageId: number }) => void) | undefined;
    let markSendStarted!: () => void;
    const sendStarted = new Promise<void>((resolve) => {
      markSendStarted = resolve;
    });
    const bridge: TelegramBridge = {
      clearIncoming() {},
      sendText() {
        sendCount += 1;
        if (sendCount === 1) return Promise.resolve({ messageId: 1 });
        markSendStarted();
        return new Promise((resolve) => {
          releaseSend = resolve;
        });
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    let releaseSleep: (() => void) | undefined;
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          {
            chat_id: "@daily_bot",
            enabled: true,
            delete_after: null,
            action_interval: 0,
            actions: [{ type: "send_text", text: "签到" }],
          },
        ],
      },
      getNow: () => now,
      random: () => 0,
      sleep: async (_milliseconds, signal) => {
        await new Promise<void>((resolve) => {
          releaseSleep = resolve;
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      connect: async () => testConnection(bridge),
    });
    const events: SignerRuntimeEvent[] = [];
    const unsubscribe = runtime.subscribe((event) => events.push(event));

    await runtime.startScheduler();
    await waitForCondition(() => releaseSleep !== undefined);
    const manualRun = runtime.runOnce();
    await sendStarted;
    const manualHandle = await manualRun;
    expect(manualHandle.runId).not.toBeNull();

    releaseSleep?.();
    await waitForCondition(
      () =>
        events.some(
          (event) =>
            event.type === "run-skipped" &&
            event.reason === "run_in_progress",
        ),
    );
    expect(events.some((event) => event.type === "runtime-error")).toBe(false);
    expect(runtime.getStatus().phase).toBe("scheduled");

    releaseSend?.({ messageId: 2 });
    await manualHandle.result;
    await runtime.stopScheduler();
    unsubscribe();
    await runtime.close();
  });

  it("pauses scheduling when the Telegram session is no longer authorized", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-runtime-auth-"));
    workdirs.push(workdir);
    const now = new Date(2026, 11, 17, 8, 0, 1);
    const bridge: TelegramBridge = {
      clearIncoming() {},
      async sendText() {
        throw new Error("AUTH_KEY_UNREGISTERED");
      },
      async deleteMessages() {},
      async waitForIncoming() {
        return [];
      },
      async clickCallback() {},
    };
    const runtime = new SignerRuntime({
      workdir,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 0,
        chats: [
          {
            chat_id: "@daily_bot",
            enabled: true,
            delete_after: null,
            action_interval: 0,
            actions: [{ type: "send_text", text: "签到" }],
          },
        ],
      },
      getNow: () => now,
      connect: async () => testConnection(bridge),
    });
    const events: SignerRuntimeEvent[] = [];
    const unsubscribe = runtime.subscribe((event) => events.push(event));

    await runtime.startScheduler();
    await waitForCondition(() => runtime.getStatus().phase === "paused");

    expect(runtime.getStatus().errorCode).toBe("AUTH_KEY_UNREGISTERED");
    expect(runtime.getStatus().nextRunAt).toBeNull();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "runtime-error",
        code: "AUTH_KEY_UNREGISTERED",
      }),
    );
    unsubscribe();
    await runtime.close();
  });
});

async function waitForCondition(
  condition: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for the expected runtime state");
    }
    await delay(10);
  }
}

function waitForNextRun(events: SignerRuntimeEvent[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 5_000;
    const check = () => {
      if (
        events.some(
          (event) =>
            event.type === "runtime-status" && event.status.nextRunAt !== null,
        )
      ) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error("Runtime did not publish the next scheduled run"));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

async function waitForNextRunAt(runtime: SignerRuntime, expected: Date): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (runtime.getStatus().nextRunAt?.getTime() === expected.getTime()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Expected next run at ${expected.toISOString()}`);
}
