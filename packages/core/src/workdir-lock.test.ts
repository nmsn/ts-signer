import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { acquireWorkdirLock, withWorkdirLock } from "./lock.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("acquireWorkdirLock", () => {
  it("blocks another process until the owning process releases the profile lock", () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-lock-"));
    directories.push(workdir);
    const release = acquireWorkdirLock(workdir);
    const probe = spawnLockProbe(workdir);

    expect(probe.status).toBe(0);
    expect(probe.stdout).toBe("WORKDIR_BUSY");

    release();

    const retry = spawnLockProbe(workdir);
    expect(retry.status).toBe(0);
    expect(retry.stdout).toBe("ACQUIRED");
  });

  it("releases the profile lock when an asynchronous operation fails", async () => {
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-lock-"));
    directories.push(workdir);

    await expect(
      withWorkdirLock(workdir, async () => {
        expect(spawnLockProbe(workdir).stdout).toBe("WORKDIR_BUSY");
        throw new Error("operation failed");
      }),
    ).rejects.toThrow("operation failed");

    expect(spawnLockProbe(workdir).stdout).toBe("ACQUIRED");
  });
});

function spawnLockProbe(workdir: string) {
  const coreEntry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  const script = `
    import { pathToFileURL } from "node:url";
    const core = await import(pathToFileURL(process.argv[1]).href);
    try {
      const release = core.acquireWorkdirLock(process.argv[2]);
      release();
      process.stdout.write("ACQUIRED");
    } catch (error) {
      process.stdout.write(error.code ?? "UNEXPECTED_ERROR");
    }
  `;

  return spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script, coreEntry, workdir],
    { encoding: "utf8", timeout: 5_000 },
  );
}
