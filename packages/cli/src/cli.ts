#!/usr/bin/env node
import {
  CORE_VERSION,
  createAccountProfile,
  listAccountProfiles,
  logoutAccountProfile,
  SqliteSignRecordStore,
  ensureWorkdir,
  loadConfig,
  loadCredentials,
  loginAndListDialogs,
  normalizeAccountName,
  resolveCredentials,
  resolveAccountWorkdir,
  resolveWorkdir,
  workdirPaths,
  WorkdirBusyError,
  saveCredentials,
  type SignHistoryReply,
  type SignHistoryRun,
  type SignRunResult,
  SignerRuntime,
  acquireWorkdirLock,
  withWorkdirLock,
} from "@ts-signer/core";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cancel, isCancel, password, text } from "@clack/prompts";
import { defineCommand, runMain } from "citty";
import { runInitWizard } from "./wizard.js";

try {
  process.loadEnvFile();
} catch (error) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
    throw error;
  }
}

let baseWorkdir = resolveWorkdir();
let workdir = baseWorkdir;
let selectedProfile = "default";

function printSignResult(result: SignRunResult): void {
  if (result.skipped) {
    console.log(
      result.skipReason === "no_enabled_chats"
        ? "No enabled chats are configured; skipped."
        : "Today's check-in is already complete; skipped.",
    );
    return;
  }

  for (const chat of result.chats) {
    console.log(
      `${chat.success ? "✓" : "✗"} ${chat.chatName ? `${chat.chatName} ` : ""}${String(chat.chatId)}`,
    );
    for (const [index, action] of chat.actions.entries()) {
      const description = `${action.action.type}: ${action.action.text}`;
      console.log(
        `  ${action.success ? "✓" : "✗"} ${index + 1}. ${description}${
          action.error ? ` — ${action.error}` : ""
        }`,
      );
    }
    if (
      chat.replies.length === 0 &&
      chat.actions.some(
        (action) => action.success && action.action.type === "send_text",
      )
    ) {
      console.log("  No replies observed in the 10-second window.");
    }
    for (const reply of chat.replies) {
      console.log(`  ↳ ${formatReply(reply)}`);
    }
  }

  console.log(
    result.success
      ? "Telegram actions completed successfully; check-in success is unconfirmed."
      : "Telegram actions incomplete; the round was not recorded as signed.",
  );
}

function formatReply(
  reply: Pick<SignHistoryReply, "senderType" | "senderName" | "relation" | "text">,
): string {
  const relation = reply.relation === "direct_reply" ? "direct reply" : "same-chat window";
  const senderName = oneLine(reply.senderName) || "Unknown sender";
  const messageText = oneLine(reply.text) || "[non-text message]";
  return `${reply.senderType} ${senderName} [${relation}]: ${messageText}`;
}

function oneLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString();
}

function printHistory(runs: SignHistoryRun[]): void {
  if (runs.length === 0) {
    console.log("No sign-in history found.");
    return;
  }

  const statuses = {
    running: "unfinished",
    success: "actions succeeded (unconfirmed)",
    partial: "actions partially failed",
    failed: "actions failed",
  } satisfies Record<SignHistoryRun["executionStatus"], string>;

  for (const run of runs) {
    const status = run.terminationReason ?? run.executionStatus;
    console.log(
      `#${run.id} ${formatDate(run.startedAt)} ${run.trigger} — ${status === "cancelled" ? "cancelled" : status === "interrupted" ? "interrupted" : statuses[status]}`,
    );
    for (const chat of run.chats) {
      const name = chat.chatName ? `${chat.chatName} ` : "";
      const outcome =
        chat.actionStatus === "success"
          ? "actions succeeded; unconfirmed"
          : "actions failed; confirmation unavailable";
      console.log(
        `  ${chat.actionStatus === "success" ? "✓" : "✗"} ${name}${chat.chatId} — ${outcome}`,
      );
      if (chat.error) {
        console.log(`    Error: ${chat.error}`);
      }
      for (const action of chat.actions) {
        const code = action.errorCode ? ` (${action.errorCode})` : "";
        console.log(
          `    Action ${action.position + 1}: ${action.type} — ${action.resultStatus}${code}`,
        );
      }
      if (chat.replies.length === 0) {
        console.log("    No replies observed.");
      }
      for (const reply of chat.replies) {
        console.log(`    ↳ ${formatDate(reply.receivedAt)} ${formatReply(reply)}`);
      }
    }
  }
}

async function promptForCredentials(targetWorkdir: string): Promise<void> {
  const apiIdInput = await text({
    message: "Telegram API ID",
    validate(value) {
      const apiId = Number(value);
      if (!Number.isInteger(apiId) || apiId <= 0) {
        return "API ID must be a positive integer";
      }
    },
  });
  if (isCancel(apiIdInput)) {
    cancel("Login cancelled");
    throw new Error("Login cancelled");
  }

  const apiHash = await password({
    message: "Telegram API hash",
    validate(value) {
      if (!value?.trim()) {
        return "API hash is required";
      }
    },
  });
  if (isCancel(apiHash)) {
    cancel("Login cancelled");
    throw new Error("Login cancelled");
  }

  saveCredentials(targetWorkdir, {
    apiId: Number(apiIdInput),
    apiHash,
  });
}

async function ensureCredentials(targetWorkdir: string): Promise<void> {
  ensureWorkdir(targetWorkdir);
  if (loadCredentials(targetWorkdir)) {
    return;
  }

  try {
    await resolveCredentials(targetWorkdir);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !error.message.startsWith("Telegram API credentials not found.")
    ) {
      throw error;
    }
    await promptForCredentials(targetWorkdir);
  }
}

const login = defineCommand({
  meta: {
    name: "login",
    description: "Log in to Telegram and list recent dialogs",
  },
  async run() {
    await withWorkdirLock(workdir, async () => {
      await ensureCredentials(workdir);
      const dialogs = await loginAndListDialogs(workdir);
      console.table(dialogs);
    });
  },
});

const logout = defineCommand({
  meta: {
    name: "logout",
    description: "Log out the Telegram account selected by --profile",
  },
  async run() {
    await withWorkdirLock(workdir, async () => {
      const loggedOut = await logoutAccountProfile(workdir);
      if (!loggedOut) {
        console.log(`No local Telegram session found for profile "${selectedProfile}".`);
        return;
      }
      console.log(`Logged out profile "${selectedProfile}" from Telegram.`);
    });
  },
});

const accountList = defineCommand({
  meta: {
    name: "list",
    description: "List local account profiles",
  },
  run() {
    console.table(
      listAccountProfiles(baseWorkdir).map(({ name, workdir: profileWorkdir }) => ({
        profile: name,
        selected: name === selectedProfile ? "✓" : "",
        session: fs.existsSync(
          path.join(workdirPaths(profileWorkdir).sessionDir, "telegram.session"),
        )
          ? "file present"
          : "file missing",
      })),
    );
  },
});

const accountAdd = defineCommand({
  meta: {
    name: "add",
    description: "Create a profile and log in a Telegram account",
  },
  args: {
    name: {
      type: "positional",
      description: "Profile name (letters, numbers, hyphens, underscores)",
      required: true,
    },
  },
  async run({ args }) {
    const name = normalizeAccountName(args.name);
    if (name === "default") {
      throw new Error('The profile name "default" is reserved for the base work directory.');
    }
    const profileWorkdir = resolveAccountWorkdir(baseWorkdir, name);
    if (listAccountProfiles(baseWorkdir).some((profile) => profile.name === name)) {
      throw new Error(
        `Profile "${name}" already exists. To log in or retry, run: ts-signer --profile ${name} login`,
      );
    }

    await withWorkdirLock(profileWorkdir, async () => {
      createAccountProfile(baseWorkdir, name);
      await ensureCredentials(profileWorkdir);
      const dialogs = await loginAndListDialogs(profileWorkdir);
      console.log(`Profile "${name}" logged in. Recent dialogs:`);
      console.table(dialogs);
      console.log(`Use it with: ts-signer --profile ${name} init`);
    });
  },
});

const account = defineCommand({
  meta: {
    name: "account",
    description: "Manage isolated Telegram account profiles",
  },
  subCommands: {
    add: accountAdd,
    list: accountList,
  },
});

const init = defineCommand({
  meta: {
    name: "init",
    description: "Create an interactive signer configuration",
  },
  async run() {
    await withWorkdirLock(workdir, () => runInitWizard(workdir));
  },
});

const runOnce = defineCommand({
  meta: {
    name: "run-once",
    description: "Run one sign-in round even if it already ran",
  },
  async run() {
    const runtime = new SignerRuntime({
      workdir,
      config: loadConfig(workdir),
    });
    try {
      const { result } = await runtime.runOnce({ force: true, trigger: "manual" });
      const signResult = await result;
      printSignResult(signResult);
      if (!signResult.success) {
        process.exitCode = 1;
      }
    } finally {
      await runtime.close();
    }
  },
});

const history = defineCommand({
  meta: {
    name: "history",
    description: "Show recent sign-in runs and observed replies",
  },
  args: {
    limit: {
      type: "string",
      description: "Number of recent runs to show (1–100, default: 20)",
    },
  },
  run({ args }) {
    const limit = args.limit === undefined ? 20 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("History limit must be an integer from 1 to 100.");
    }
    let releaseLock: (() => void) | undefined;
    let store: SqliteSignRecordStore | undefined;
    try {
      releaseLock = acquireWorkdirLock(workdir);
      store = new SqliteSignRecordStore(workdir);
      store.recoverInterruptedRuns(new Date());
    } catch (error) {
      store?.close();
      store = undefined;
      releaseLock?.();
      releaseLock = undefined;
      if (!(error instanceof WorkdirBusyError)) {
        throw error;
      }
      store = new SqliteSignRecordStore(workdir, { readOnly: true });
    }
    if (!store) {
      throw new Error("Unable to open the history database.");
    }
    try {
      printHistory(store.listRuns(limit));
    } finally {
      store.close();
      releaseLock?.();
    }
  },
});

const run = defineCommand({
  meta: {
    name: "run",
    description: "Run sign-in rounds on the configured schedule",
  },
  async run() {
    const runtime = new SignerRuntime({
      workdir,
      config: loadConfig(workdir),
    });
    let stopRequested = false;
    let resolveStop!: () => void;
    const stopped = new Promise<void>((resolve) => {
      resolveStop = resolve;
    });
    const stop = () => {
      if (stopRequested) return;
      stopRequested = true;
      void runtime.stopScheduler().finally(resolveStop);
    };
    const unsubscribe = runtime.subscribe((event) => {
      if (event.type === "run-finished") {
        printSignResult(event.result);
      } else if (event.type === "runtime-error") {
        console.error(`Runtime ${event.code}: ${event.message}`);
      }
    });

    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      await runtime.startScheduler();
      if (!stopRequested) await stopped;
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      unsubscribe();
      await runtime.close();
    }
  },
});

const main = defineCommand({
  meta: {
    name: "ts-signer",
    version: CORE_VERSION,
    description: "Telegram sign-in automation",
  },
  args: {
    workdir: {
      type: "string",
      description: "Working directory",
    },
    profile: {
      type: "string",
      description: "Account profile to use (default: base work directory)",
    },
  },
  setup({ args }) {
    baseWorkdir = resolveWorkdir(args.workdir);
    selectedProfile = args.profile ? normalizeAccountName(args.profile) : "default";
    workdir = resolveAccountWorkdir(baseWorkdir, selectedProfile);
  },
  subCommands: {
    init,
    login,
    logout,
    account,
    run,
    history,
    "run-once": runOnce,
  },
});

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(fs.realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  await runMain(main);
}

export { main };
