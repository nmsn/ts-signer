import fs from "node:fs";
import {
  createDefaultChat,
  loginAndListDialogs,
  loadConfig,
  mergeChatSelection,
  normalizeChatKey,
  parseChatTarget,
  parseChatTargets,
  parseSignAt,
  saveConfig,
  type SignAction,
  type SignChat,
  type SignerConfig,
  type ChatTarget,
  workdirPaths,
} from "@ts-signer/core";
import {
  cancel,
  confirm,
  intro,
  isCancel,
  multiline,
  multiselect,
  outro,
  select,
  text,
} from "@clack/prompts";

class WizardCancelled extends Error {}

type TargetInputMode = "recent" | "batch" | "manual";

function promptValue<T>(value: T): Exclude<T, symbol> {
  if (isCancel(value)) {
    cancel("Configuration cancelled");
    throw new WizardCancelled();
  }
  return value as Exclude<T, symbol>;
}

function required(value: string | undefined): string | undefined {
  if (!value?.trim()) {
    return "A value is required";
  }
}

function nonNegativeInteger(value: string | undefined): string | undefined {
  const parsed = Number(value);
  if (!value?.trim() || !Number.isSafeInteger(parsed) || parsed < 0) {
    return "Enter a non-negative integer";
  }
}

async function promptAction(type: SignAction["type"]): Promise<SignAction> {
  const actionText = promptValue(
    await text({
      message:
        type === "send_text"
          ? "Text to send"
          : "Inline keyboard text to click",
      initialValue: type === "send_text" ? "签到" : undefined,
      validate: required,
    }),
  );
  return { type, text: actionText.trim() };
}

async function promptActions(): Promise<SignAction[]> {
  const actions: SignAction[] = [await promptAction("send_text")];
  while (
    promptValue(
      await confirm({
        message: "Add another action?",
        initialValue: false,
      }),
    )
  ) {
    const type = promptValue(
      await select<SignAction["type"]>({
        message: "Action type",
        options: [
          { value: "send_text", label: "Send text" },
          {
            value: "click_keyboard_by_text",
            label: "Click inline keyboard by text",
          },
        ],
      }),
    );
    actions.push(await promptAction(type));
  }
  return actions;
}

async function promptDeleteAfter(): Promise<number | null> {
  return promptValue(
    await select<number | null>({
      message: "Delete sent messages after how long?",
      initialValue: 10,
      options: [
        { value: null, label: "Don't delete" },
        { value: 10, label: "10 seconds" },
        { value: 30, label: "30 seconds" },
        { value: 60, label: "60 seconds" },
      ],
    }),
  );
}

async function configureSharedChatSettings(
  targets: ChatTarget[],
): Promise<SignChat[]> {
  const actions = await promptActions();
  const deleteAfter = await promptDeleteAfter();
  return targets.map((target) =>
    createDefaultChat(target, { actions, deleteAfter }),
  );
}

async function selectRecentChats(
  dialogs: Awaited<ReturnType<typeof loginAndListDialogs>>,
  existingConfig?: SignerConfig,
): Promise<SignChat[]> {
  const existingById = new Map(
    (existingConfig?.chats ?? []).map((chat) => [
      normalizeChatKey(chat.chat_id),
      chat,
    ]),
  );
  const targetsById = new Map<string, ChatTarget>();
  const optionsById = new Map<string, { value: string; label: string }>();

  for (const dialog of dialogs) {
    const key = normalizeChatKey(dialog.id);
    targetsById.set(key, { id: dialog.id, name: dialog.name });
    optionsById.set(key, {
      value: key,
      label: `${dialog.type}: ${dialog.name} (${dialog.id})`,
    });
  }

  for (const chat of existingConfig?.chats ?? []) {
    const key = normalizeChatKey(chat.chat_id);
    if (optionsById.has(key)) {
      continue;
    }
    targetsById.set(key, { id: chat.chat_id, name: chat.name });
    optionsById.set(key, {
      value: key,
      label: `Configured: ${chat.name ?? chat.chat_id} (${chat.chat_id})`,
    });
  }

  const initialValues = [...existingById.keys()].filter((key) => optionsById.has(key));
  const selectedIds = promptValue(
    await multiselect<string>({
      message: "Select target chats (existing chats are checked; use space to toggle)",
      options: [...optionsById.values()],
      initialValues,
      required: true,
    }),
  );

  const selectedTargets = selectedIds.map((id) => {
    const key = normalizeChatKey(id);
    const target = targetsById.get(key);
    if (!target) {
      throw new Error(`Unable to resolve selected chat: ${id}`);
    }
    return { key, target };
  });
  const addedTargets = selectedTargets
    .filter(({ key }) => !existingById.has(key))
    .map(({ target }) => target);
  const addedChats = addedTargets.length > 0
    ? await configureSharedChatSettings(addedTargets)
    : [];
  const addedById = new Map(
    addedChats.map((chat) => [String(chat.chat_id).toLowerCase(), chat]),
  );

  return mergeChatSelection({
    existing: existingConfig?.chats ?? [],
    selected: selectedTargets.map(({ target }) => target),
    createChat(target) {
      const added = addedById.get(normalizeChatKey(target.id));
      if (!added) {
        throw new Error(
          `Unable to configure selected chat: ${normalizeChatKey(target.id)}`,
        );
      }
      return added;
    },
  });
}

async function promptChat(): Promise<SignChat> {
  const chatId = promptValue(
    await text({
      message: "Chat ID or @username",
      validate: required,
    }),
  );
  const name = promptValue(
    await text({
      message: "Optional chat name",
      placeholder: "Leave blank to omit",
    }),
  ).trim();

  const actions = await promptActions();
  const deleteAfter = await promptDeleteAfter();

  return {
    ...createDefaultChat(
      {
        id: parseChatTarget(chatId),
        ...(name ? { name } : {}),
      },
      { actions, deleteAfter },
    ),
  };
}

export async function runInitWizard(workdir: string): Promise<void> {
  intro("Configure ts-signer");

  try {
    const configPath = workdirPaths(workdir).config;
    let existingConfig: SignerConfig | undefined;
    if (fs.existsSync(configPath)) {
      const overwrite = promptValue(
        await confirm({
          message: `${configPath} already exists. Overwrite it? Existing chats can be kept or removed in the recent-chat selection.`,
          initialValue: false,
        }),
      );
      if (!overwrite) {
        cancel("Existing configuration kept");
        return;
      }
      existingConfig = loadConfig(workdir);
    }

    const inputMode = promptValue(
      await select<TargetInputMode>({
        message: "How would you like to add chats?",
        options: [
          {
            value: "recent",
            label: "Choose multiple from recent Telegram dialogs",
          },
          { value: "batch", label: "Paste multiple chat IDs or @usernames" },
          { value: "manual", label: "Enter chats one at a time" },
        ],
      }),
    );

    let chats: SignChat[];
    if (inputMode === "recent") {
      const dialogs = await loginAndListDialogs(workdir, 50);
      if (dialogs.length === 0 && !existingConfig?.chats.length) {
        throw new Error("No recent Telegram dialogs were found.");
      }
      chats = await selectRecentChats(dialogs, existingConfig);
    } else if (inputMode === "batch") {
      const pastedIds = promptValue(
        await multiline({
          message:
            "Paste chat IDs or @usernames, separated by lines, commas, semicolons, or spaces",
          placeholder: "-1001234567890\n@sign_bot",
          showSubmit: true,
          validate(value) {
            try {
              parseChatTargets(value ?? "");
            } catch (error) {
              return error instanceof Error ? error.message : "Invalid chat list";
            }
          },
        }),
      );
      chats = await configureSharedChatSettings(parseChatTargets(pastedIds));
    } else {
      chats = [];
      do {
        chats.push(await promptChat());
      } while (
        promptValue(
          await confirm({
            message: "Add another chat?",
            initialValue: false,
          }),
        )
      );
    }

    const signAtInput = promptValue(
      await text({
        message: "Sign-in time or cron expression",
        initialValue: existingConfig?.sign_at ?? "08:00:00",
        validate(value) {
          try {
            parseSignAt(value ?? "");
          } catch (error) {
            return error instanceof Error ? error.message : "Invalid schedule";
          }
        },
      }),
    );
    const randomSecondsInput = promptValue(
      await text({
        message: "Maximum random delay in seconds",
        initialValue: String(existingConfig?.random_seconds ?? 60),
        validate: nonNegativeInteger,
      }),
    );

    const config: SignerConfig = {
      version: 2,
      ...(existingConfig?.timezone
        ? { timezone: existingConfig.timezone }
        : {}),
      sign_at: parseSignAt(signAtInput),
      random_seconds: Number(randomSecondsInput),
      sign_interval: 1,
      reply_timeout_seconds: existingConfig?.reply_timeout_seconds ?? 60,
      chats,
    };
    saveConfig(workdir, config);
    outro(`Configuration saved to ${configPath}`);
  } catch (error) {
    if (error instanceof WizardCancelled) {
      return;
    }
    throw error;
  }
}
