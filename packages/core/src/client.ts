import path from "node:path";
import {
  TelegramClient,
  tl,
  type ChatType,
  type Dialog,
  type Message,
  type Peer,
} from "@mtcute/node";
import { resolveCredentialsSync, type TelegramCredentials } from "./credentials.js";
import { ensureWorkdir, workdirPaths } from "./paths.js";
import type {
  IncomingMessage,
  ObservedMessage,
  TelegramBridge,
} from "./signer.js";

export type DialogSummary = {
  id: number;
  name: string;
  type: "user" | "bot" | ChatType;
  username?: string;
};

export type DialogFilter = {
  limit?: number;
  search?: string;
  types?: DialogSummary["type"][];
};

export type DialogCursor = {
  offsetDate: string;
  offsetId: number;
  peerId: number;
};

export type DialogPageFilter = DialogFilter & {
  cursor?: DialogCursor;
};

export type DialogPage = {
  dialogs: DialogSummary[];
  nextCursor: DialogCursor | null;
};

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("The Telegram operation was cancelled.") as Error & {
    code: string;
  };
  error.code = "RUN_CANCELLED";
  throw error;
}

import { sleepWithSignal } from "./sleep.js";
import { parseChatTarget } from "./config-edit.js";

function resolveDialogLimit(limit: number | undefined): number {
  const resolved = limit ?? 50;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > 1_000) {
    throw new Error("Dialog limit must be an integer from 1 to 1000.");
  }
  return resolved;
}

export async function withFloodRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  signal?: AbortSignal,
): Promise<T> {
  let retries = 0;
  while (true) {
    throwIfAborted(signal);
    try {
      return await fn();
    } catch (error) {
      if (
        !tl.RpcError.is(error, "FLOOD_WAIT_%d") ||
        retries >= maxRetries
      ) {
        throw error;
      }
      retries += 1;
      await sleepWithSignal(error.seconds * 1_000, signal);
      throwIfAborted(signal);
    }
  }
}

export function createTelegramClient(
  workdir: string,
  credentials?: TelegramCredentials,
): TelegramClient {
  const resolved = credentials ?? resolveCredentialsSync(workdir);
  ensureWorkdir(workdir);
  const { sessionDir } = workdirPaths(workdir);

  return new TelegramClient({
    ...resolved,
    storage: path.join(sessionDir, "telegram.session"),
  });
}

function chatKeys(message: Message): string[] {
  const keys = [String(message.chat.id)];
  if (message.chat.username) {
    keys.push(`@${message.chat.username.toLowerCase()}`);
    keys.push(message.chat.username.toLowerCase());
  }
  return keys;
}

function normalizeChatKey(chatId: number | string): string {
  return typeof chatId === "string" ? chatId.toLowerCase() : String(chatId);
}

function toIncomingMessage(message: Message): ObservedMessage {
  const sender = message.sender;
  let senderType: ObservedMessage["senderType"];
  if (sender?.type === "user") {
    senderType = sender.isBot ? "bot" : "human";
  } else if (sender?.type === "chat" && sender.chatType === "channel") {
    senderType = "channel";
  } else if (sender && sender.id === message.chat.id) {
    senderType = "anonymous";
  } else {
    senderType = "unknown";
  }

  const buttons =
    message.markup?.type === "inline"
      ? message.markup.buttons
          .flat()
          .flatMap((button) =>
            button.type._ === "inlineButtonTypeCallback"
              ? [{ text: button.text, data: button.type.data }]
              : [],
          )
      : [];
  return {
    messageId: message.id,
    chatId: message.chat.id,
    date: message.date ?? new Date(),
    text: message.text ?? "",
    senderId: sender?.id ?? null,
    senderName: sender?.displayName ?? "Unknown sender",
    senderType,
    replyToMessageId: message.replyToMessage?.id ?? null,
    buttons,
  };
}

type MessageWatcher = {
  messages: ObservedMessage[];
  resolve(messages: ObservedMessage[]): void;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
};

export function createTelegramBridge(client: TelegramClient): TelegramBridge {
  const buffers = new Map<string, IncomingMessage[]>();
  const waiters = new Map<string, () => void>();
  const watchers = new Map<string, Set<MessageWatcher>>();

  client.onNewMessage.add((message) => {
    if (message.isOutgoing || message.isService) {
      return;
    }
    const incoming = toIncomingMessage(message);
    const keys = chatKeys(message);

    const activeWatchers = new Set(
      keys.flatMap((key) => [...(watchers.get(key) ?? [])]),
    );
    for (const watcher of activeWatchers) {
      watcher.messages.push(incoming);
    }

    if (incoming.buttons.length === 0) {
      return;
    }

    const callbackMessage: IncomingMessage = {
      messageId: incoming.messageId,
      buttons: incoming.buttons,
    };
    const messages =
      keys.map((key) => buffers.get(key)).find((buffer) => buffer !== undefined) ??
      [];
    messages.push(callbackMessage);
    for (const key of keys) {
      buffers.set(key, messages);
      waiters.get(key)?.();
    }
  });

  const drain = (key: string): IncomingMessage[] => {
    const messages = buffers.get(key) ?? [];
    for (const [alias, buffer] of buffers) {
      if (buffer === messages) {
        buffers.delete(alias);
      }
    }
    return messages;
  };

  return {
    async sendText(chatId, text, signal) {
      const message = await withFloodRetry(
        () => client.sendText(chatId, text),
        3,
        signal,
      );
      return { messageId: message.id };
    },
    deleteMessages(chatId, ids, signal) {
      return withFloodRetry(() => client.deleteMessagesById(chatId, ids), 3, signal);
    },
    clearIncoming(chatId) {
      drain(normalizeChatKey(chatId));
    },
    watchIncoming(chatId, timeoutMs) {
      const key = normalizeChatKey(chatId);
      let watcher!: MessageWatcher;
      let finish!: () => void;
      const result = new Promise<ObservedMessage[]>((resolve) => {
        watcher = {
          messages: [],
          resolve,
          timer: setTimeout(() => finish(), timeoutMs),
          settled: false,
        };
      });

      const removeWatcher = () => {
        const watchersForChat = watchers.get(key);
        watchersForChat?.delete(watcher);
        if (watchersForChat?.size === 0) {
          watchers.delete(key);
        }
      };
      finish = () => {
        if (watcher.settled) {
          return;
        }
        watcher.settled = true;
        clearTimeout(watcher.timer);
        removeWatcher();
        watcher.resolve(watcher.messages);
      };

      const watchersForChat = watchers.get(key) ?? new Set<MessageWatcher>();
      watchersForChat.add(watcher);
      watchers.set(key, watchersForChat);
      return { result, cancel: finish };
    },
    async waitForIncoming(chatId, timeoutMs, signal) {
      const key = normalizeChatKey(chatId);
      const buffered = drain(key);
      if (buffered.length > 0) return buffered;
      if (signal?.aborted) return [];

      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          if (waiters.get(key) === finish) waiters.delete(key);
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        waiters.set(key, finish);
        signal?.addEventListener("abort", finish, { once: true });
        if (signal?.aborted) finish();
      });
      return drain(key);
    },
    async clickCallback(chatId, messageId, data, signal) {
      await withFloodRetry(
        () =>
          client.getCallbackAnswer({
          chatId,
          message: messageId,
          data,
          }),
        3,
        signal,
      );
    },
  };
}

export async function loginAndListDialogs(
  workdir: string,
  limit = 20,
): Promise<DialogSummary[]> {
  const client = createTelegramClient(workdir);

  try {
    await client.start();
    return await listDialogs(client, { limit });
  } finally {
    await client.destroy();
  }
}

export async function listDialogs(
  client: Pick<TelegramClient, "iterDialogs">,
  filter: DialogFilter = {},
): Promise<DialogSummary[]> {
  const limit = resolveDialogLimit(filter.limit);
  const search = filter.search?.trim().toLocaleLowerCase();
  const dialogs: DialogSummary[] = [];

  for await (const dialog of client.iterDialogs({ limit })) {
    const summary = dialogSummary(dialog.peer);
    if (matchesDialog(summary, search, filter.types)) dialogs.push(summary);
  }

  return dialogs;
}

export async function listDialogPage(
  client: Pick<TelegramClient, "iterDialogs" | "resolvePeer">,
  filter: DialogPageFilter = {},
): Promise<DialogPage> {
  const limit = resolveDialogLimit(filter.limit);
  const iteratorOptions: NonNullable<
    Parameters<TelegramClient["iterDialogs"]>[0]
  > = {
    limit: limit + 1,
  };
  if (filter.cursor) {
    const offsetDate = new Date(filter.cursor.offsetDate);
    if (Number.isNaN(offsetDate.getTime())) {
      throw new Error("Dialog cursor contains an invalid offset date.");
    }
    iteratorOptions.offsetDate = offsetDate;
    iteratorOptions.offsetId = filter.cursor.offsetId;
    iteratorOptions.offsetPeer = await client.resolvePeer(filter.cursor.peerId);
  }

  const loadedDialogs: Dialog[] = [];
  for await (const dialog of client.iterDialogs(iteratorOptions)) {
    loadedDialogs.push(dialog);
  }

  const hasMore = loadedDialogs.length > limit;
  const pageDialogs = loadedDialogs.slice(0, limit);
  const search = filter.search?.trim().toLocaleLowerCase();
  const dialogs = pageDialogs
    .map((dialog) => dialogSummary(dialog.peer))
    .filter((dialog) => matchesDialog(dialog, search, filter.types));
  const cursorDialog = hasMore
    ? [...pageDialogs].reverse().find((dialog) => dialog.lastMessage)
    : undefined;

  return {
    dialogs,
    nextCursor: cursorDialog?.lastMessage
      ? {
          offsetDate: cursorDialog.lastMessage.date.toISOString(),
          offsetId: cursorDialog.lastMessage.id,
          peerId: cursorDialog.peer.id,
        }
      : null,
  };
}

export async function resolveChat(
  client: Pick<TelegramClient, "getPeer">,
  idOrUsername: number | string,
): Promise<DialogSummary> {
  const target =
    typeof idOrUsername === "number"
      ? idOrUsername
      : parseChatTarget(idOrUsername);
  if (typeof target === "number" && !Number.isSafeInteger(target)) {
    throw new Error(
      `Chat ID is outside the safe integer range: ${idOrUsername}`,
    );
  }
  return dialogSummary(await client.getPeer(target));
}

function dialogSummary(peer: Peer): DialogSummary {
  const type: DialogSummary["type"] =
    peer.type === "user" ? (peer.isBot ? "bot" : "user") : peer.chatType;
  return {
    id: peer.id,
    name: peer.displayName,
    type,
    ...(peer.username ? { username: peer.username } : {}),
  };
}

function matchesDialog(
  dialog: DialogSummary,
  search: string | undefined,
  types: DialogFilter["types"],
): boolean {
  if (types && !types.includes(dialog.type)) return false;
  if (!search) return true;
  const searchable = [
    dialog.name,
    String(dialog.id),
    dialog.username ?? "",
    dialog.username ? `@${dialog.username}` : "",
  ]
    .join(" ")
    .toLocaleLowerCase();
  return searchable.includes(search);
}
