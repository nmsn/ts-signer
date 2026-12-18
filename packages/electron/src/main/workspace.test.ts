import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
