import type { SignAction, SignerConfig } from "./config.js";
import { authenticationErrorCode } from "./auth-errors.js";
import { findButtonByText } from "./keyboard.js";
import { needSign } from "./schedule.js";
import { sleepWithSignal } from "./sleep.js";
import type { SignHistoryStore, SignRecordStore } from "./store.js";

type ChatId = number | string;

export type IncomingButton = {
  text: string;
  data: Uint8Array;
};

export type IncomingMessage = {
  messageId: number;
  buttons: IncomingButton[];
};

export type ObservedMessage = IncomingMessage & {
  chatId: number;
  date: Date;
  text: string;
  senderId: number | null;
  senderName: string;
  senderType: "bot" | "human" | "channel" | "anonymous" | "unknown";
  replyToMessageId: number | null;
};

export type SignReply = {
  sentMessageId: number;
  messageId: number;
  receivedAt: Date;
  senderId: number | null;
  senderName: string;
  senderType: ObservedMessage["senderType"];
  replyToMessageId: number | null;
  relation: "direct_reply" | "time_window";
  text: string;
};

export type IncomingWatch = {
  result: Promise<ObservedMessage[]>;
  cancel(): void;
};

export type SignActionResult = {
  action: SignAction;
  success: boolean;
  status?: "success" | "failed" | "cancelled" | "unknown";
  startedAt?: Date;
  finishedAt?: Date;
  errorCode?: string;
  error?: string;
};

export type SignChatResult = {
  chatId: ChatId;
  chatName?: string;
  position: number;
  success: boolean;
  actions: SignActionResult[];
  replies: SignReply[];
};

export type SignRunResult = {
  skipped: boolean;
  skipReason?: "already_signed" | "no_enabled_chats";
  success: boolean;
  timezone?: string;
  terminationReason?: "cancelled" | "interrupted";
  errorCode?: string;
  runId?: number;
  chats: SignChatResult[];
};

export type SignRunEvent =
  | {
      type: "run-started";
      runId: number;
      trigger: "scheduled" | "manual";
      startedAt: Date;
      chatCount: number;
    }
  | {
      type: "chat-started";
      runId: number;
      position: number;
      chatId: string;
      chatName: string | null;
    }
  | {
      type: "action-started";
      runId: number;
      position: number;
      actionIndex: number;
      action: SignAction;
    }
  | {
      type: "action-finished";
      runId: number;
      position: number;
      actionIndex: number;
      result: SignActionResult;
    }
  | {
      type: "chat-finished";
      runId: number;
      result: SignChatResult;
    }
  | {
      type: "run-finished";
      runId: number;
      result: SignRunResult;
      finishedAt: Date;
    };

export interface TelegramBridge {
  sendText(
    chatId: ChatId,
    text: string,
    signal?: AbortSignal,
  ): Promise<{ messageId: number }>;
  deleteMessages(
    chatId: ChatId,
    ids: number[],
    signal?: AbortSignal,
  ): Promise<void>;
  clearIncoming(chatId: ChatId): void;
  watchIncoming?(chatId: ChatId, timeoutMs: number): IncomingWatch;
  waitForIncoming(
    chatId: ChatId,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<IncomingMessage[]>;
  clickCallback(
    chatId: ChatId,
    messageId: number,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<void>;
}

type SignOnceOptions = {
  config: SignerConfig;
  bridge: TelegramBridge;
  store: SignRecordStore;
  force?: boolean;
  trigger?: "scheduled" | "manual";
  chatIds?: ChatId[];
  advanceCheckpoint?: boolean;
  now?: Date;
  clickTimeoutMs?: number;
  replyTimeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: SignRunEvent) => void;
};

class SignRunCancelledError extends Error {
  readonly code = "RUN_CANCELLED";

  constructor() {
    super("The sign-in round was cancelled.");
    this.name = "SignRunCancelledError";
  }
}

let syntheticRunSequence = 0;

function nextSyntheticRunId(): number {
  syntheticRunSequence += 1;
  return syntheticRunSequence;
}

function supportsHistory(store: SignRecordStore): store is SignHistoryStore {
  const candidate = store as Partial<SignHistoryStore>;
  return (
    typeof candidate.beginRun === "function" &&
    typeof candidate.recordChat === "function" &&
    typeof candidate.finishRun === "function" &&
    typeof candidate.listRuns === "function" &&
    typeof candidate.queryRuns === "function" &&
    typeof candidate.getRun === "function" &&
    typeof candidate.getDailyStats === "function" &&
    typeof candidate.recoverInterruptedRuns === "function" &&
    typeof candidate.clearHistory === "function" &&
    typeof candidate.resetCheckpoint === "function"
  );
}

export async function signOnce({
  config,
  bridge,
  store,
  force = false,
  trigger = "scheduled",
  chatIds,
  advanceCheckpoint = true,
  now = new Date(),
  clickTimeoutMs = 10_000,
  replyTimeoutMs = 10_000,
  signal,
  onEvent,
}: SignOnceOptions): Promise<SignRunResult> {
  const requestedChatIds = chatIds
    ? new Set(chatIds.map((chatId) => String(chatId)))
    : undefined;
  const activeChats = config.chats
    .map((chat, position) => ({ chat, position }))
    .filter(
      ({ chat }) =>
        chat.enabled !== false &&
        (!requestedChatIds || requestedChatIds.has(String(chat.chat_id))),
    );
  if (activeChats.length === 0) {
    return {
      skipped: true,
      skipReason: "no_enabled_chats",
      success: true,
      chats: [],
    };
  }

  if (!needSign(store.load(), config.sign_at, now, force, config.timezone)) {
    return {
      skipped: true,
      skipReason: "already_signed",
      success: true,
      chats: [],
    };
  }

  const historyStore = supportsHistory(store) ? store : undefined;
  const runId = historyStore?.beginRun(now, trigger) ?? nextSyntheticRunId();
  onEvent?.({
    type: "run-started",
    runId,
    trigger,
    startedAt: now,
    chatCount: activeChats.length,
  });
  const chatResults: SignChatResult[] = [];
  let cancelled = false;
  let authenticationError: string | null = null;
  for (const [activeIndex, { chat, position }] of activeChats.entries()) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const chatStartedAt = new Date();
    const replies: SignReply[] = [];
    const actionResults: SignActionResult[] = [];
    bridge.clearIncoming(chat.chat_id);
    onEvent?.({
      type: "chat-started",
      runId,
      position,
      chatId: String(chat.chat_id),
      chatName: chat.name ?? null,
    });
    for (const [actionIndex, action] of chat.actions.entries()) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const actionStartedAt = new Date();
      onEvent?.({
        type: "action-started",
        runId,
        position,
        actionIndex,
        action,
      });
      let outcomeUnknown = false;
      const callBridge = async <T>(operation: () => Promise<T>): Promise<T> => {
        try {
          return await operation();
        } catch (error) {
          if (signal?.aborted || error instanceof SignRunCancelledError) {
            outcomeUnknown = true;
          }
          throw error;
        }
      };
      try {
        if (action.type === "send_text") {
          const watch = bridge.watchIncoming?.(chat.chat_id, replyTimeoutMs);
          const cancelWatch = () => watch?.cancel();
          signal?.addEventListener("abort", cancelWatch, { once: true });
          let sent: { messageId: number };
          try {
              sent = await callBridge(() =>
                bridge.sendText(chat.chat_id, action.text, signal),
              );
          } catch (error) {
            watch?.cancel();
            signal?.removeEventListener("abort", cancelWatch);
            throw error;
          }

          let deleteError: unknown;
          if (chat.delete_after !== null) {
            try {
              await sleepWithSignal(chat.delete_after * 1_000, signal);
              if (signal?.aborted) throw new SignRunCancelledError();
              await callBridge(() =>
                bridge.deleteMessages(chat.chat_id, [sent.messageId], signal),
              );
            } catch (error) {
              deleteError = error;
            }
          }

          const incoming = watch ? await watch.result : [];
          signal?.removeEventListener("abort", cancelWatch);
          replies.push(
            ...incoming.map((message) => ({
              sentMessageId: sent.messageId,
              messageId: message.messageId,
              receivedAt: message.date,
              senderId: message.senderId,
              senderName: message.senderName,
              senderType: message.senderType,
              replyToMessageId: message.replyToMessageId,
              relation:
                message.replyToMessageId === sent.messageId
                  ? ("direct_reply" as const)
                  : ("time_window" as const),
              text: message.text.slice(0, 2_000),
            })),
          );
          if (deleteError !== undefined) {
            throw deleteError;
          }
        } else {
          const deadline = Date.now() + clickTimeoutMs;
          let match:
            | {
                message: IncomingMessage;
                button: IncomingMessage["buttons"][number];
              }
            | undefined;

          do {
            if (signal?.aborted) throw new SignRunCancelledError();
            const messages = await bridge.waitForIncoming(
              chat.chat_id,
              Math.max(0, deadline - Date.now()),
              signal,
            );
            if (signal?.aborted) throw new SignRunCancelledError();
            match = messages
              .map((message) => ({
                message,
                button: findButtonByText(message.buttons, action.text),
              }))
              .find(
                (
                  candidate,
                ): candidate is {
                  message: IncomingMessage;
                  button: IncomingMessage["buttons"][number];
                } => candidate.button !== undefined,
              );
          } while (!match && Date.now() < deadline);

          if (!match) {
            throw new Error(
              `No callback button containing "${action.text}" found`,
            );
          }
          await callBridge(() =>
            bridge.clickCallback(
              chat.chat_id,
              match.message.messageId,
              match.button.data,
              signal,
            ),
          );
        }

        actionResults.push({
          action,
          success: true,
          status: "success",
          startedAt: actionStartedAt,
          finishedAt: new Date(),
        });
      } catch (error) {
        const wasCancelled = signal?.aborted || error instanceof SignRunCancelledError;
        const authCode = authenticationErrorCode(error);
        if (authCode) authenticationError = authCode;
        const status = wasCancelled
          ? outcomeUnknown
            ? "unknown"
            : "cancelled"
          : "failed";
        actionResults.push({
          action,
          success: false,
          status,
          startedAt: actionStartedAt,
          finishedAt: new Date(),
          ...(wasCancelled
            ? { errorCode: outcomeUnknown ? "RESULT_UNKNOWN" : "RUN_CANCELLED" }
            : {}),
          ...(authCode ? { errorCode: authCode } : {}),
          error: error instanceof Error ? error.message : String(error),
        });
        cancelled ||= wasCancelled;
      }

      onEvent?.({
        type: "action-finished",
        runId,
        position,
        actionIndex,
        result: actionResults[actionResults.length - 1],
      });

      if (cancelled || authenticationError) break;
      if (actionIndex < chat.actions.length - 1) {
        await sleepWithSignal(chat.action_interval * 1_000, signal);
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
      }
    }

    const chatResult: SignChatResult = {
      chatId: chat.chat_id,
      ...(chat.name ? { chatName: chat.name } : {}),
      position,
      success:
        !cancelled &&
        !authenticationError &&
        actionResults.length === chat.actions.length &&
        actionResults.every((result) => result.success),
      actions: actionResults,
      replies,
    };
    chatResults.push(chatResult);
    historyStore?.recordChat(runId, chatResult, chatStartedAt, new Date());
    onEvent?.({ type: "chat-finished", runId, result: chatResult });

    if (cancelled || authenticationError) break;
    if (activeIndex < activeChats.length - 1) {
      await sleepWithSignal(config.sign_interval * 1_000, signal);
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
    }
  }

  const success = !cancelled && chatResults.length === activeChats.length &&
    chatResults.every((result) => result.success);
  const result: SignRunResult = {
    skipped: false,
    success,
    ...(config.timezone ? { timezone: config.timezone } : {}),
    ...(cancelled ? { terminationReason: "cancelled" as const } : {}),
    ...(authenticationError
      ? { errorCode: authenticationError }
      : cancelled
        ? { errorCode: "RUN_CANCELLED" }
        : {}),
    runId,
    chats: chatResults,
  };
  if (historyStore) {
    historyStore.finishRun(runId, result, new Date(), { advanceCheckpoint });
  } else if (success && advanceCheckpoint) {
    store.markSigned(now, config.timezone);
  }
  onEvent?.({
    type: "run-finished",
    runId,
    result,
    finishedAt: new Date(),
  });
  return result;
}
