import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "citty";
import {
  createAccountProfile,
  saveConfig,
  SqliteSignRecordStore,
} from "@ts-signer/core";
import { main } from "./cli.js";

const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryWorkdir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-cli-"));
  directories.push(directory);
  return directory;
}

describe("CLI regression", () => {
  it("lists profiles for the selected workdir", async () => {
    const baseWorkdir = temporaryWorkdir();
    createAccountProfile(baseWorkdir, "personal");
    const table = vi.spyOn(console, "table").mockImplementation(() => {});

    await runCommand(main, {
      rawArgs: ["--workdir", baseWorkdir, "account", "list"],
    });

    expect(table).toHaveBeenCalledTimes(1);
    const rows = table.mock.calls[0]?.[0] as Array<{
      profile: string;
      selected: string;
    }>;
    expect(rows.map((row) => row.profile)).toEqual(["default", "personal"]);
    expect(rows.find((row) => row.selected)?.profile).toBe("default");
  });

  it("reads history with an explicit limit for the selected profile", async () => {
    const baseWorkdir = temporaryWorkdir();
    const profile = createAccountProfile(baseWorkdir, "history");
    saveConfig(profile.workdir, {
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 0,
      chats: [],
    });
    const startedAt = new Date("2026-12-17T08:00:00.000Z");
    const chat = {
      chatId: "-1001234567890",
      position: 0,
      success: true,
      actions: [],
      replies: [],
    };
    const store = new SqliteSignRecordStore(profile.workdir);
    const runId = store.beginRun(startedAt, "manual");
    store.recordChat(runId, chat, startedAt, startedAt);
    store.finishRun(
      runId,
      { skipped: false, success: true, chats: [chat] },
      startedAt,
    );
    store.close();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runCommand(main, {
      rawArgs: [
        "--workdir",
        baseWorkdir,
        "--profile",
        "history",
        "history",
        "--limit",
        "1",
      ],
    });

    const output = log.mock.calls.map((call) => call.join(" ")).join("\n");
    expect(output).toContain(`#${runId}`);
    expect(output).toContain("-1001234567890");
  });
});
