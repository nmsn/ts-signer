import { describe, expect, it, vi } from "vitest";
import type { SignerConfig } from "./config.js";
import type { SignRecordStore } from "./store.js";
import {
  signOnce,
  type IncomingMessage,
  type TelegramBridge,
} from "./signer.js";

class FakeBridge implements TelegramBridge {
  readonly sent: Array<{ chatId: number | string; text: string }> = [];
  readonly deleted: Array<{
    chatId: number | string;
    ids: number[];
  }> = [];
  readonly clicked: Array<{
    chatId: number | string;
    messageId: number;
    data: Uint8Array;
  }> = [];
  incoming: IncomingMessage[] = [];
  readonly cleared: Array<number | string> = [];

  clearIncoming(chatId: number | string): void {
    this.cleared.push(chatId);
    this.incoming = [];
  }

  async sendText(
    chatId: number | string,
    text: string,
  ): Promise<{ messageId: number }> {
    this.sent.push({ chatId, text });
    return { messageId: 42 };
  }

  async deleteMessages(
    chatId: number | string,
    ids: number[],
  ): Promise<void> {
    this.deleted.push({ chatId, ids });
  }

  async waitForIncoming(
    _chatId: number | string,
    _timeoutMs: number,
  ): Promise<IncomingMessage[]> {
    return this.incoming;
  }

  async clickCallback(
    chatId: number | string,
    messageId: number,
    data: Uint8Array,
  ): Promise<void> {
    this.clicked.push({ chatId, messageId, data });
  }
}

class FakeStore implements SignRecordStore {
  state = {
    last_signed_date: null,
    last_signed_at: null,
  };
  readonly marked: Date[] = [];

  load() {
    return this.state;
  }

  markSigned(at: Date): void {
    this.marked.push(at);
  }
}

function config(
  actions: SignerConfig["chats"][number]["actions"],
): SignerConfig {
  return {
    version: 2,
    sign_at: "0 6 * * *",
    random_seconds: 0,
    sign_interval: 0,
    chats: [
      {
        chat_id: "@signbot",
        delete_after: null,
        action_interval: 0,
        actions,
      },
    ],
  };
}

describe("signOnce", () => {
  it("sends configured text and marks the round signed", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const now = new Date("2026-10-14T06:03:12.000Z");

    await signOnce({
      config: config([{ type: "send_text", text: "/sign" }]),
      bridge,
      store,
      now,
    });

    expect(bridge.sent).toEqual([{ chatId: "@signbot", text: "/sign" }]);
    expect(store.marked).toEqual([now]);
  });

  it("returns start and finish times for each action", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();

    const result = await signOnce({
      config: config([{ type: "send_text", text: "/sign" }]),
      bridge,
      store,
      now: new Date("2026-12-17T08:00:00.000Z"),
    });

    const action = result.chats[0]?.actions[0];
    expect(action?.startedAt).toBeInstanceOf(Date);
    expect(action?.finishedAt).toBeInstanceOf(Date);
    expect(action?.finishedAt?.getTime()).toBeGreaterThanOrEqual(
      action?.startedAt?.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it("finds a matching callback button and clicks it", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const callbackData = new Uint8Array([1, 2, 3]);
    bridge.waitForIncoming = vi.fn().mockResolvedValue([
      {
        messageId: 77,
        buttons: [
          { text: "Help", data: new Uint8Array([0]) },
          { text: "每日签到", data: callbackData },
        ],
      },
    ]);

    await signOnce({
      config: config([
        { type: "click_keyboard_by_text", text: "签到" },
      ]),
      bridge,
      store,
      clickTimeoutMs: 25,
    });

    expect(bridge.clicked).toEqual([
      {
        chatId: "@signbot",
        messageId: 77,
        data: callbackData,
      },
    ]);
  });

  it("keeps waiting after an unrelated keyboard and clicks a later match", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const callbackData = new Uint8Array([4, 5, 6]);
    const waitForIncoming = vi
      .fn<TelegramBridge["waitForIncoming"]>()
      .mockResolvedValueOnce([
        {
          messageId: 76,
          buttons: [{ text: "Help", data: new Uint8Array([0]) }],
        },
      ])
      .mockResolvedValueOnce([
        {
          messageId: 77,
          buttons: [{ text: "每日签到", data: callbackData }],
        },
      ]);
    bridge.waitForIncoming = waitForIncoming;

    await signOnce({
      config: config([
        { type: "click_keyboard_by_text", text: "签到" },
      ]),
      bridge,
      store,
      clickTimeoutMs: 25,
    });

    expect(waitForIncoming).toHaveBeenCalledTimes(2);
    expect(bridge.clicked).toEqual([
      {
        chatId: "@signbot",
        messageId: 77,
        data: callbackData,
      },
    ]);
  });

  it("clears stale callbacks before waiting for a matching button", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    bridge.incoming = [
      {
        messageId: 76,
        buttons: [
          { text: "签到", data: new Uint8Array([1]) },
        ],
      },
    ];

    await signOnce({
      config: config([
        { type: "click_keyboard_by_text", text: "签到" },
      ]),
      bridge,
      store,
      clickTimeoutMs: 1,
    });

    expect(bridge.cleared).toEqual(["@signbot"]);
    expect(bridge.clicked).toEqual([]);
    warn.mockRestore();
  });

  it("reports callback timeout and does not mark the round signed", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();

    const result = await signOnce({
      config: config([
        { type: "click_keyboard_by_text", text: "missing" },
      ]),
      bridge,
      store,
      clickTimeoutMs: 1,
    });

    expect(bridge.clicked).toEqual([]);
    expect(result.success).toBe(false);
    expect(result.chats[0]?.actions[0]?.error).toContain("No callback button");
    expect(store.marked).toHaveLength(0);
  });

  it("reports a failed action without marking the round signed", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    bridge.sendText = vi.fn().mockRejectedValue(new Error("offline"));

    const result = await signOnce({
      config: config([{ type: "send_text", text: "/sign" }]),
      bridge,
      store,
    });

    expect(result.success).toBe(false);
    expect(result.chats[0]?.actions[0]?.error).toBe("offline");
    expect(store.marked).toHaveLength(0);
  });

  it("continues with later actions after one action fails", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    bridge.sendText = vi
      .fn<TelegramBridge["sendText"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ messageId: 43 });

    const result = await signOnce({
      config: config([
        { type: "send_text", text: "/first" },
        { type: "send_text", text: "/second" },
      ]),
      bridge,
      store,
    });

    expect(bridge.sendText).toHaveBeenCalledTimes(2);
    expect(bridge.sendText).toHaveBeenNthCalledWith(
      2,
      "@signbot",
      "/second",
      undefined,
    );
    expect(result.success).toBe(false);
    expect(result.chats[0]?.actions.map((action) => action.success)).toEqual([
      false,
      true,
    ]);
    expect(store.marked).toHaveLength(0);
  });

  it("returns without actions or marking when the round is not due", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const now = new Date(2026, 9, 14, 10, 0, 0);
    store.state = {
      last_signed_date: "2026-10-14",
      last_signed_at: new Date(2026, 9, 14, 6, 3, 0).toISOString(),
    };

    await signOnce({
      config: config([{ type: "send_text", text: "/sign" }]),
      bridge,
      store,
      now,
    });

    expect(bridge.sent).toEqual([]);
    expect(store.marked).toEqual([]);
  });

  it("does not run or mark a round when every configured chat is disabled", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const disabledConfig = config([{ type: "send_text", text: "/sign" }]);
    disabledConfig.chats[0].enabled = false;

    const result = await signOnce({
      config: disabledConfig,
      bridge,
      store,
      force: true,
    });

    expect(result).toEqual({
      skipped: true,
      success: true,
      chats: [],
      skipReason: "no_enabled_chats",
    });
    expect(bridge.sent).toEqual([]);
    expect(store.marked).toEqual([]);
  });

  it("runs only the requested chats without advancing the daily checkpoint", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const signerConfig: SignerConfig = {
      version: 2,
      sign_at: "0 6 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [
        {
          chat_id: "@first_bot",
          delete_after: null,
          action_interval: 0,
          actions: [{ type: "send_text", text: "/first" }],
        },
        {
          chat_id: "@second_bot",
          delete_after: null,
          action_interval: 0,
          actions: [{ type: "send_text", text: "/second" }],
        },
      ],
    };

    const result = await signOnce({
      config: signerConfig,
      bridge,
      store,
      force: true,
      trigger: "manual",
      chatIds: ["@second_bot"],
      advanceCheckpoint: false,
    });

    expect(bridge.sent).toEqual([{ chatId: "@second_bot", text: "/second" }]);
    expect(result.chats.map((chat) => chat.chatId)).toEqual(["@second_bot"]);
    expect(result.success).toBe(true);
    expect(store.marked).toEqual([]);
  });

  it("cancels between actions and does not execute the rest of the round", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const controller = new AbortController();
    const sendText = bridge.sendText.bind(bridge);
    bridge.sendText = async (chatId, text) => {
      const result = await sendText(chatId, text);
      if (text === "/first") controller.abort();
      return result;
    };
    const result = await signOnce({
      config: config([
        { type: "send_text", text: "/first" },
        { type: "send_text", text: "/second" },
      ]),
      bridge,
      store,
      signal: controller.signal,
    });

    expect(bridge.sent).toEqual([{ chatId: "@signbot", text: "/first" }]);
    expect(result.success).toBe(false);
    expect(result.terminationReason).toBe("cancelled");
    expect(store.marked).toHaveLength(0);
  });

  it("records an in-flight action as unknown when cancelled mid-request", async () => {
    const bridge = new FakeBridge();
    const store = new FakeStore();
    const controller = new AbortController();
    let rejectSend: ((error: Error) => void) | undefined;
    bridge.sendText = async () => {
      controller.abort();
      return new Promise((_resolve, reject) => {
        rejectSend = reject;
      });
    };

    const run = signOnce({
      config: config([{ type: "send_text", text: "/first" }]),
      bridge,
      store,
      signal: controller.signal,
    });
    rejectSend?.(new Error("request aborted"));
    const result = await run;

    expect(result.success).toBe(false);
    expect(result.terminationReason).toBe("cancelled");
    expect(result.chats[0]?.actions[0]).toMatchObject({
      status: "unknown",
      errorCode: "RESULT_UNKNOWN",
    });
  });
});
