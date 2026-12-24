import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "./workspace.js";
import { acquireWorkdirLock, SqliteSignRecordStore, withWorkdirLock } from "@ts-signer/core";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-workspace-"));
  directories.push(directory);
  return directory;
}

describe("WorkspaceService", () => {
  it("loads the default workdir and profiles, then persists the selected profile", () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = path.join(tempDirectory(), "signer-data");
    fs.mkdirSync(path.join(baseWorkdir, "accounts", "personal"), { recursive: true });

    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: baseWorkdir });

    expect(workspace.getSnapshot()).toMatchObject({
      baseWorkdir,
      activeProfile: "default",
      activeWorkdir: baseWorkdir,
      profiles: [
        expect.objectContaining({ name: "default", isDefault: true }),
        expect.objectContaining({ name: "personal", isDefault: false }),
      ],
    });
    expect(workspace.selectProfile("personal").activeWorkdir).toBe(
      path.join(baseWorkdir, "accounts", "personal"),
    );
    expect(workspace.getSettings()).toEqual({
      baseWorkdir,
      activeProfile: "personal",
      activeWorkdir: path.join(baseWorkdir, "accounts", "personal"),
      appIcon: "classic",
    });
    expect(workspace.listProfiles().map((profile) => profile.name)).toEqual([
      "default",
      "personal",
    ]);

    const reopened = new WorkspaceService({ userDataPath, defaultWorkdir: "/ignored" });
    expect(reopened.getSnapshot().activeProfile).toBe("personal");
    expect(reopened.getSnapshot().baseWorkdir).toBe(baseWorkdir);
  });

  it("defaults existing settings to the classic icon and keeps the dark choice across workspaces", () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = tempDirectory();
    fs.writeFileSync(path.join(userDataPath, "settings.json"), JSON.stringify({ baseWorkdir }));
    const workspace = new WorkspaceService({ userDataPath });

    expect(workspace.getSettings().appIcon).toBe("classic");
    workspace.setAppIcon("dark");
    expect(workspace.createProfile("personal").appIcon).toBe("dark");
    expect(workspace.selectWorkdir(tempDirectory()).appIcon).toBe("dark");
    expect(new WorkspaceService({ userDataPath }).getSettings().appIcon).toBe("dark");
  });

  it("falls back to the classic icon for an unrecognized saved choice", () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = tempDirectory();
    fs.writeFileSync(path.join(userDataPath, "settings.json"), JSON.stringify({ baseWorkdir, appIcon: "unknown" }));

    expect(new WorkspaceService({ userDataPath }).getSettings().appIcon).toBe("classic");
  });

  it("stores app credentials outside profile directories", () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = path.join(tempDirectory(), "signer-data");
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: baseWorkdir });

    expect(workspace.getAppCredentials()).toBeNull();
    const saved = workspace.saveAppCredentials({ apiId: 6111111, apiHash: "a".repeat(32) });

    expect(saved).toEqual({ apiId: "6111111", apiHash: "aaaaaaaa" + "\u2026" + "aaaa", source: "file" });
    expect(workspace.getAppCredentials()).toEqual(saved);
    expect(fs.existsSync(path.join(userDataPath, "credentials.json"))).toBe(true);
    expect(fs.existsSync(path.join(baseWorkdir, "credentials.json"))).toBe(false);
  });

  it("rejects selecting a profile that does not exist", () => {
    const userDataPath = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: tempDirectory() });

    expect(() => workspace.selectProfile("missing")).toThrowError(
      expect.objectContaining({ code: "PROFILE_NOT_FOUND" }),
    );
    expect(() => workspace.selectProfile("Not Valid")).toThrowError(
      expect.objectContaining({ code: "INVALID_PROFILE_NAME" }),
    );
  });

  it("creates a profile and makes it active", () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = path.join(tempDirectory(), "signer-data");
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: baseWorkdir });

    const snapshot = workspace.createProfile("Personal");

    expect(snapshot.activeProfile).toBe("personal");
    expect(snapshot.profiles.map((profile) => profile.name)).toContain("personal");
    expect(fs.existsSync(path.join(baseWorkdir, "accounts", "personal", "session"))).toBe(true);
    expect(() => workspace.createProfile("personal")).toThrowError(
      expect.objectContaining({ code: "PROFILE_ALREADY_EXISTS" }),
    );
  });

  it("reads and saves a versioned config while rejecting stale edits", () => {
    const userDataPath = tempDirectory();
    const workdir = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: workdir });
    const initial = workspace.getConfig();
    expect(initial.config.chats).toEqual([]);
    expect(initial.revision).toBeNull();

    const saved = workspace.updateConfig({
      expectedRevision: null,
      config: { ...initial.config, chats: [{ chat_id: -1001, enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] }] },
    });
    expect(saved.config.chats[0].actions).toEqual([{ type: "send_text", text: "签到" }]);
    expect(saved.revision).toBeTruthy();
    expect(() => workspace.updateConfig({ expectedRevision: null, config: saved.config })).toThrowError(
      expect.objectContaining({ code: "CONFIG_REVISION_CONFLICT" }),
    );
  });

  it("requests the next dialog page for the active profile", async () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = tempDirectory();
    const dialogPageProvider = vi.fn(async () => ({ dialogs: [], nextCursor: null }));
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: baseWorkdir, dialogPageProvider });
    workspace.createProfile("personal");
    const filter = { limit: 100, search: "alpha", cursor: { offsetDate: "2026-12-18T00:00:00.000Z", offsetId: 5, peerId: 42 } };

    await workspace.listDialogs(filter);

    expect(dialogPageProvider).toHaveBeenCalledWith(path.join(baseWorkdir, "accounts", "personal"), null, filter);
  });

  it("queries history and daily stats, while keeping clear and checkpoint reset independent", async () => {
    const userDataPath = tempDirectory();
    const workdir = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: workdir });
    const startedAt = new Date("2026-12-18T01:00:00.000Z");
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const runId = store.beginRun(startedAt, "manual");
        const chat = { chatId: "-100900", chatName: "history group", position: 0, success: true, actions: [], replies: [] };
        store.recordChat(runId, chat, startedAt, startedAt);
        store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, startedAt);
        store.markSigned(startedAt);
      } finally { store.close(); }
    });

    const page = await workspace.listHistory({ limit: 1 });
    const details = await workspace.getHistory(page.runs[0].id);
    const stats = await workspace.getDailyStats({ timezone: "UTC" });
    expect(page.runs[0]).toMatchObject({ executionStatus: "success", chatCount: 1 });
    expect(details?.chats[0].chatName).toBe("history group");
    expect(stats[0]).toMatchObject({ date: "2026-12-18", successfulRuns: 1, successfulChats: 1 });

    await workspace.clearHistory();
    expect((await workspace.listHistory({})).total).toBe(0);
    expect((await workspace.getDailyStats({ timezone: "UTC" })).length).toBe(0);
    const checkpointAfterClear = await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try { return store.load(); } finally { store.close(); }
    });
    expect(checkpointAfterClear.last_signed_at).toBe(startedAt.toISOString());

    await workspace.resetCheckpoint();
    const checkpointAfterReset = await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try { return store.load(); } finally { store.close(); }
    });
    expect(checkpointAfterReset.last_signed_at).toBeNull();
  });

  it("changes the workspace directory and returns to its default profile", () => {
    const userDataPath = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: tempDirectory() });
    workspace.createProfile("personal");
    const nextWorkdir = tempDirectory();

    const snapshot = workspace.selectWorkdir(nextWorkdir);

    expect(snapshot.baseWorkdir).toBe(nextWorkdir);
    expect(snapshot.activeProfile).toBe("default");
    expect(new WorkspaceService({ userDataPath }).getSettings().baseWorkdir).toBe(nextWorkdir);
  });

  it("logs out the active profile while holding its workdir lock", async () => {
    const userDataPath = tempDirectory();
    const baseWorkdir = path.join(tempDirectory(), "signer-data");
    const logoutProvider = vi.fn(async (workdir: string) => {
      try {
        acquireWorkdirLock(workdir)();
        return false;
      } catch (error) {
        return error instanceof Error && "code" in error && error.code === "WORKDIR_BUSY";
      }
    });
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: baseWorkdir, logoutProvider });
    workspace.createProfile("personal");

    await expect(workspace.logoutProfile()).resolves.toBe(true);

    expect(logoutProvider).toHaveBeenCalledWith(path.join(baseWorkdir, "accounts", "personal"), null);
  });

  it("reports the latest run status for each configured chat using the configured timezone", async () => {
    const userDataPath = tempDirectory();
    const workdir = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: workdir });
    workspace.updateConfig({
      expectedRevision: null,
      config: {
        version: 2,
        sign_at: "0 8 * * *",
        random_seconds: 0,
        sign_interval: 1,
        timezone: "Asia/Shanghai",
        chats: [
          { chat_id: "-1001", name: "first", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
          { chat_id: "-1002", name: "second", enabled: false, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        ],
      },
    });
    const at = new Date("2026-12-18T00:30:00.000Z");
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const runId = store.beginRun(at, "manual");
        store.recordChat(runId, { chatId: "-1001", position: 0, success: true, actions: [], replies: [] }, at, at);
        store.finishRun(runId, { skipped: false, success: true, chats: [] }, at);
      } finally { store.close(); }
    });

    await expect(workspace.getChatStatuses(new Date("2026-12-18T02:00:00.000Z"))).resolves.toEqual([
      expect.objectContaining({ chatId: "-1001", runId: 1, actionStatus: "success", executedToday: true }),
      expect.objectContaining({ chatId: "-1002", runId: null, executedToday: false }),
    ]);
  });

  it("returns failed chat IDs from only the latest run", async () => {
    const userDataPath = tempDirectory();
    const workdir = tempDirectory();
    const workspace = new WorkspaceService({ userDataPath, defaultWorkdir: workdir });
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const olderAt = new Date("2026-12-19T01:00:00.000Z");
        const older = store.beginRun(olderAt, "scheduled");
        store.recordChat(older, { chatId: "-1001", position: 0, success: false, actions: [], replies: [] }, olderAt, olderAt);
        store.finishRun(older, { skipped: false, success: false, chats: [] }, olderAt);
        const latestAt = new Date("2026-12-20T01:00:00.000Z");
        const latest = store.beginRun(latestAt, "scheduled");
        store.recordChat(latest, { chatId: "-1002", position: 0, success: false, actions: [], replies: [] }, latestAt, latestAt);
        store.recordChat(latest, { chatId: "-1003", position: 1, success: true, actions: [], replies: [] }, latestAt, latestAt);
        store.finishRun(latest, { skipped: false, success: false, chats: [] }, latestAt);
      } finally { store.close(); }
    });

    await expect(workspace.getLatestFailedChatIds()).resolves.toEqual(["-1002"]);
  });
});
