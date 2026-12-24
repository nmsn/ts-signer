import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadAppCredentials,
  maskAppCredentials,
  saveAppCredentials,
} from "./app-credentials.js";

const directories: string[] = [];

function tempDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ts-signer-app-credentials-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("app credentials", () => {
  it("reads credentials from explicit environment variables", () => {
    expect(loadAppCredentials({
      userDataPath: tempDirectory(),
      env: { TG_API_ID: "6111111", TG_API_HASH: "a".repeat(32) },
    })).toEqual({ apiId: 6111111, apiHash: "a".repeat(32), source: "env" });
  });

  it("rejects malformed environment credentials instead of silently ignoring them", () => {
    expect(() => loadAppCredentials({
      userDataPath: tempDirectory(),
      env: { TG_API_ID: "not-a-number", TG_API_HASH: "short" },
    })).toThrowError(/TG_API_ID/);
  });

  it("saves credentials outside profiles with restrictive permissions and masks them", () => {
    const userDataPath = tempDirectory();

    saveAppCredentials(userDataPath, { apiId: 6111111, apiHash: "b".repeat(32) });

    const stored = loadAppCredentials({ userDataPath, env: {} });
    expect(stored).toEqual({ apiId: 6111111, apiHash: "b".repeat(32), source: "file" });
    expect(maskAppCredentials(stored!)).toEqual({
      apiId: "6111111",
      apiHash: "bbbbbbbb…bbbb",
      source: "file",
    });
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(userDataPath, "credentials.json")).mode & 0o777).toBe(0o600);
    }
  });

  it("prefers environment credentials over the saved file", () => {
    const userDataPath = tempDirectory();
    saveAppCredentials(userDataPath, { apiId: 1111111, apiHash: "c".repeat(32) });

    expect(loadAppCredentials({
      userDataPath,
      env: { TG_API_ID: "2222222", TG_API_HASH: "d".repeat(32) },
    })).toEqual({ apiId: 2222222, apiHash: "d".repeat(32), source: "env" });
  });
});
