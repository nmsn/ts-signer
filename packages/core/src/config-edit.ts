import type { SignAction, SignChat } from "./config.js";

export type ChatTarget = {
  id: number | string;
  name?: string;
};

export type DefaultChatOptions = {
  actions?: SignAction[];
  deleteAfter?: number | null;
};

export function normalizeChatKey(chatId: number | string): string {
  return String(chatId).trim().toLocaleLowerCase();
}

export function parseChatTarget(value: string): number | string {
  const target = value.trim();
  if (/^-?\d+$/.test(target)) {
    const numericId = Number(target);
    if (!Number.isSafeInteger(numericId)) {
      throw new Error(`Chat ID is outside the safe integer range: ${target}`);
    }
    return numericId;
  }
  if (/^@?[A-Za-z0-9_]+$/.test(target)) return target;
  throw new Error(`Invalid chat ID or @username: ${target}`);
}

export function parseChatTargets(input: string): ChatTarget[] {
  const tokens = input.split(/[\s,;]+/).filter(Boolean);
  if (tokens.length === 0) {
    throw new Error("Enter at least one chat ID or @username");
  }

  const targets = new Map<string, ChatTarget>();
  for (const token of tokens) {
    const id = parseChatTarget(token);
    const key = normalizeChatKey(id);
    if (!targets.has(key)) {
      targets.set(key, { id });
    }
  }
  return [...targets.values()];
}

export function createDefaultChat(
  target: ChatTarget,
  options: DefaultChatOptions = {},
): SignChat {
  const actions = options.actions ?? [{ type: "send_text", text: "签到" }];
  return {
    chat_id: target.id,
    ...(target.name ? { name: target.name } : {}),
    enabled: true,
    delete_after: options.deleteAfter ?? null,
    action_interval: 1,
    actions: actions.map((action) => ({ ...action })),
  };
}

export function mergeChatSelection(options: {
  existing: SignChat[];
  selected: ChatTarget[];
  createChat: (target: ChatTarget) => SignChat;
}): SignChat[] {
  const existingByKey = new Map(
    options.existing.map((chat) => [normalizeChatKey(chat.chat_id), chat]),
  );
  const selectedKeys = new Set<string>();
  const result: SignChat[] = [];

  for (const target of options.selected) {
    const key = normalizeChatKey(target.id);
    if (selectedKeys.has(key)) continue;
    selectedKeys.add(key);
    result.push(existingByKey.get(key) ?? options.createChat(target));
  }

  return result;
}
