import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAccountProfile,
  listAccountProfiles,
  logoutAccountProfile,
} from "./accounts.js";
import { withWorkdirLock } from "./lock.js";

const baseWorkdirs: string[] = [];

afterEach(() => {
  for (const workdir of baseWorkdirs.splice(0)) {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

describe("account profiles", () => {
  it("lists the default profile and named profiles with their local data state", async () => {
    const baseWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-accounts-"));
    baseWorkdirs.push(baseWorkdir);
    await withWorkdirLock(baseWorkdir, async () => {
      createAccountProfile(baseWorkdir, "work");
    });
    fs.writeFileSync(path.join(baseWorkdir, "config.json"), "{}", "utf8");
    fs.writeFileSync(
      path.join(baseWorkdir, "accounts", "work", "config.json"),
      "{}",
      "utf8",
    );

    expect(listAccountProfiles(baseWorkdir)).toEqual([
      expect.objectContaining({
        name: "default",
        isDefault: true,
        hasConfig: true,
        hasSession: false,
      }),
      expect.objectContaining({
        name: "work",
        isDefault: false,
        hasConfig: true,
        hasSession: false,
      }),
    ]);
  });

  it("creates an isolated workdir and refuses the reserved or existing profile", async () => {
    const baseWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-account-add-"));
    baseWorkdirs.push(baseWorkdir);

    const profile = await withWorkdirLock(baseWorkdir, async () =>
      createAccountProfile(baseWorkdir, "Work"),
    );

    expect(profile.name).toBe("work");
    expect(fs.statSync(path.join(profile.workdir, "session")).isDirectory()).toBe(true);
    await expect(
      withWorkdirLock(baseWorkdir, async () => createAccountProfile(baseWorkdir, "default")),
    ).rejects.toThrow(/reserved/);
    await expect(
      withWorkdirLock(profile.workdir, async () =>
        createAccountProfile(baseWorkdir, "work"),
      ),
    ).rejects.toThrow(/already exists/);
  });

  it("reports no session when logging out a profile that was never signed in", async () => {
    const baseWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-logout-"));
    baseWorkdirs.push(baseWorkdir);
    const profile = await withWorkdirLock(baseWorkdir, async () =>
      createAccountProfile(baseWorkdir, "guest"),
    );

    await expect(logoutAccountProfile(profile.workdir)).resolves.toBe(false);
  });
});
