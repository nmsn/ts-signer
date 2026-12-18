import {
  tl,
  type Dialog,
  type Message,
  type Peer,
  type TelegramClient,
} from "@mtcute/node";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  createTelegramBridge,
  listDialogs,
  listDialogPage,
  resolveChat,
  withFloodRetry,
} from "./client.js";

function floodWait(seconds = 0): tl.RpcError {
  return tl.RpcError.fromTl({
    errorCode: tl.RpcError.FLOOD,
    errorMessage: `FLOOD_WAIT_${seconds}`,
  });
}

describe("withFloodRetry", () => {
  it("retries FloodWait failures up to three times", async () => {
    let attempts = 0;

    const result = await withFloodRetry(async () => {
      attempts += 1;
      if (attempts <= 3) {
        throw floodWait();
      }
      return "ok";
    });

    expect(result).toBe("ok");
    expect(attempts).toBe(4);
  });

  it("does not retry non-FloodWait failures", async () => {
    let attempts = 0;
    const failure = new Error("offline");

    await expect(
      withFloodRetry(async () => {
        attempts += 1;
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(attempts).toBe(1);
  });

  it("does not issue a Telegram request after the retry signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let attempts = 0;

    await expect(
      withFloodRetry(async () => {
        attempts += 1;
        throw floodWait(0);
      }, 3, controller.signal),
    ).rejects.toMatchObject({ code: "RUN_CANCELLED" });

    expect(attempts).toBe(0);
  });
});

describe("createTelegramBridge", () => {
  it("does not buffer outgoing messages as incoming bot replies", async () => {
    let listener: ((message: Message) => void) | undefined;
    const client = {
      onNewMessage: {
        add(next: (message: Message) => void) {
          listener = next;
        },
      },
    } as unknown as TelegramClient;
    const bridge = createTelegramBridge(client);

    listener?.({
      id: 12,
      isOutgoing: true,
      chat: { id: 10, username: "signbot" },
      markup: {
        type: "inline",
        buttons: [
          [
            {
              _: "keyboardInlineButton",
              text: "签到",
              type: {
                _: "inlineButtonTypeCallback",
                data: new Uint8Array([1]),
              },
            },
          ],
        ],
      },
    } as Message);

    await expect(bridge.waitForIncoming("@signbot", 0)).resolves.toEqual(
      [],
    );
  });

  it("ends an incoming callback wait immediately when its signal is aborted", async () => {
    const client = {
      onNewMessage: { add() {} },
    } as unknown as TelegramClient;
    const bridge = createTelegramBridge(client);
    const controller = new AbortController();
    const pending = bridge.waitForIncoming("@signbot", 1_000, controller.signal);

    controller.abort();

    const result = await Promise.race([
      pending,
      delay(20).then(() => undefined),
    ]);
    expect(result).toEqual([]);
  });

  it("drains every alias for a chat when messages are consumed", async () => {
    let listener: ((message: Message) => void) | undefined;
    const client = {
      onNewMessage: {
        add(next: (message: Message) => void) {
          listener = next;
        },
      },
    } as unknown as TelegramClient;
    const bridge = createTelegramBridge(client);

    listener?.({
      id: 12,
      isOutgoing: false,
      chat: { id: 10, username: "signbot" },
      markup: {
        type: "inline",
        buttons: [
          [
            {
              _: "keyboardInlineButton",
              text: "签到",
              type: {
                _: "inlineButtonTypeCallback",
                data: new Uint8Array([1]),
              },
            },
          ],
        ],
      },
    } as Message);

    await expect(bridge.waitForIncoming("@signbot", 0)).resolves.toEqual([
      {
        messageId: 12,
        buttons: [{ text: "签到", data: new Uint8Array([1]) }],
      },
    ]);
    await expect(bridge.waitForIncoming(10, 0)).resolves.toEqual([]);
    await expect(bridge.waitForIncoming("signbot", 0)).resolves.toEqual([]);
  });

  it("clears buffered callbacks for every alias before a wait window", async () => {
    let listener: ((message: Message) => void) | undefined;
    const client = {
      onNewMessage: {
        add(next: (message: Message) => void) {
          listener = next;
        },
      },
    } as unknown as TelegramClient;
    const bridge = createTelegramBridge(client);

    listener?.({
      id: 12,
      isOutgoing: false,
      chat: { id: 10, username: "signbot" },
      markup: {
        type: "inline",
        buttons: [
          [
            {
              _: "keyboardInlineButton",
              text: "签到",
              type: {
                _: "inlineButtonTypeCallback",
                data: new Uint8Array([1]),
              },
            },
          ],
        ],
      },
    } as Message);

    bridge.clearIncoming("@signbot");

    await expect(bridge.waitForIncoming("@signbot", 0)).resolves.toEqual(
      [],
    );
    await expect(bridge.waitForIncoming(10, 0)).resolves.toEqual([]);
    await expect(bridge.waitForIncoming("signbot", 0)).resolves.toEqual([]);
  });
});

describe("listDialogs", () => {
  it("filters loaded dialogs by search text and peer type", async () => {
    const dialogs = [
      {
        peer: {
          id: 11,
          displayName: "Daily Sign Bot",
          username: "daily_sign",
          type: "user",
          isBot: true,
        },
      },
      {
        peer: {
          id: 12,
          displayName: "Daily Chat",
          type: "chat",
          chatType: "group",
        },
      },
      {
        peer: {
          id: 13,
          displayName: "Archive Bot",
          username: "archive_sign",
          type: "user",
          isBot: true,
        },
      },
    ];
    const client = {
      async *iterDialogs() {
        for (const dialog of dialogs) {
          yield dialog;
        }
      },
    } as unknown as TelegramClient;

    const result = await listDialogs(client, {
      limit: 10,
      search: "@daily",
      types: ["bot"],
    });

    expect(result).toEqual([
      {
        id: 11,
        name: "Daily Sign Bot",
        type: "bot",
        username: "daily_sign",
      },
    ]);
  });

  it("resolves an id or username to a reusable chat summary", async () => {
    const client = {
      async getPeer(chatId: number | string) {
        expect(chatId).toBe("@daily_sign");
        return {
          id: 11,
          displayName: "Daily Sign Bot",
          username: "daily_sign",
          type: "user",
          isBot: true,
        } as Peer;
      },
    } as unknown as TelegramClient;

    await expect(resolveChat(client, "@daily_sign")).resolves.toEqual({
      id: 11,
      name: "Daily Sign Bot",
      type: "bot",
      username: "daily_sign",
    });
  });

  it("rejects invalid chat targets before calling the Telegram SDK", async () => {
    let calls = 0;
    const client = {
      async getPeer() {
        calls += 1;
        return {} as Peer;
      },
    } as unknown as TelegramClient;

    await expect(resolveChat(client, "not a username!")).rejects.toThrow(
      /Invalid chat ID or @username/,
    );
    await expect(resolveChat(client, 1.5)).rejects.toThrow(/safe integer/);
    expect(calls).toBe(0);
  });

  it("continues dialog pagination from the last returned peer", async () => {
    const dialogs = [
      { peer: { id: 3, displayName: "Third", type: "chat", chatType: "group" }, lastMessage: { id: 30, date: new Date("2026-12-17T03:00:00.000Z") } },
      { peer: { id: 2, displayName: "Second", type: "chat", chatType: "group" }, lastMessage: { id: 20, date: new Date("2026-12-17T02:00:00.000Z") } },
      { peer: { id: 1, displayName: "First", type: "chat", chatType: "group" }, lastMessage: { id: 10, date: new Date("2026-12-17T01:00:00.000Z") } },
    ] as unknown as Dialog[];
    const resolvedPeers: number[] = [];
    const client = {
      async resolvePeer(peerId: number) {
        resolvedPeers.push(peerId);
        return { _: "inputPeerChat", chatId: peerId };
      },
      async *iterDialogs(options: { limit: number; offsetId?: number }) {
        const startIndex = options.offsetId
          ? dialogs.findIndex((dialog) => dialog.lastMessage?.id === options.offsetId) + 1
          : 0;
        yield* dialogs.slice(startIndex, startIndex + options.limit);
      },
    } as unknown as Pick<TelegramClient, "iterDialogs" | "resolvePeer">;

    const firstPage = await listDialogPage(client, { limit: 2 });
    const secondPage = await listDialogPage(client, {
      limit: 2,
      cursor: firstPage.nextCursor ?? undefined,
    });

    expect(firstPage.dialogs.map((dialog) => dialog.id)).toEqual([3, 2]);
    expect(firstPage.nextCursor).toEqual({
      offsetDate: "2026-12-17T02:00:00.000Z",
      offsetId: 20,
      peerId: 2,
    });
    expect(secondPage.dialogs.map((dialog) => dialog.id)).toEqual([1]);
    expect(secondPage.nextCursor).toBeNull();
    expect(resolvedPeers).toEqual([2]);
  });

  it("does not build a cursor from an epoch date when the last dialog has no message", async () => {
    const dialogs = [
      {
        peer: { id: 3, displayName: "Third", type: "chat", chatType: "group" },
        lastMessage: { id: 30, date: new Date("2026-12-17T03:00:00.000Z") },
      },
      {
        peer: { id: 2, displayName: "Second", type: "chat", chatType: "group" },
        lastMessage: undefined,
      },
      {
        peer: { id: 1, displayName: "First", type: "chat", chatType: "group" },
        lastMessage: undefined,
      },
    ] as unknown as Dialog[];
    const client = {
      async *iterDialogs(options: { limit: number }) {
        yield* dialogs.slice(0, options.limit);
      },
    } as unknown as Pick<TelegramClient, "iterDialogs">;

    const page = await listDialogPage(client, { limit: 2 });

    expect(page.nextCursor).toEqual({
      offsetDate: "2026-12-17T03:00:00.000Z",
      offsetId: 30,
      peerId: 3,
    });
  });
});
