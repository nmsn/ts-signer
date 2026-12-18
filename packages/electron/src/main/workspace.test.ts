import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "./workspace.js";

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
    });
    expect(workspace.listProfiles().map((profile) => profile.name)).toEqual([
      "default",
      "personal",
    ]);

    const reopened = new WorkspaceService({ userDataPath, defaultWorkdir: "/ignored" });
    expect(reopened.getSnapshot().activeProfile).toBe("personal");
    expect(reopened.getSnapshot().baseWorkdir).toBe(baseWorkdir);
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

    expect(dialogPageProvider).toHaveBeenCalledWith(path.join(baseWorkdir, "accounts", "personal"), filter);
  });
});
