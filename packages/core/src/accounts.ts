import fs from "node:fs";
import path from "node:path";
import { createTelegramClient } from "./client.js";
import type { TelegramCredentials } from "./credentials.js";
import {
  ensureWorkdir,
  normalizeAccountName,
  resolveAccountWorkdir,
  workdirPaths,
} from "./paths.js";

export type AccountProfile = {
  name: string;
  workdir: string;
  isDefault: boolean;
  hasConfig: boolean;
  hasCredentials: boolean;
  hasHistory: boolean;
  hasSession: boolean;
};

export function listAccountProfiles(baseWorkdir: string): AccountProfile[] {
  const profiles = [describeProfile("default", baseWorkdir, true)];
  const accountsDirectory = path.join(path.resolve(baseWorkdir), "accounts");
  if (!fs.existsSync(accountsDirectory)) return profiles;

  const names: string[] = [];
  for (const entry of fs.readdirSync(accountsDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      names.push(normalizeAccountName(entry.name));
    } catch {
      continue;
    }
  }
  names.sort();

  for (const name of names) {
    const workdir = resolveAccountWorkdir(baseWorkdir, name);
    profiles.push(describeProfile(name, workdir, false));
  }
  return profiles;
}

export function createAccountProfile(
  baseWorkdir: string,
  name: string,
): AccountProfile {
  const normalized = normalizeAccountName(name);
  if (normalized === "default") {
    throw new Error('The profile name "default" is reserved for the base work directory.');
  }

  const workdir = resolveAccountWorkdir(baseWorkdir, normalized);
  if (profileDataExists(workdir)) {
    throw new Error(`Profile "${normalized}" already exists.`);
  }
  fs.mkdirSync(workdir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    fs.chmodSync(workdir, 0o700);
  }
  ensureWorkdir(workdir);
  return describeProfile(normalized, workdir, false);
}

export async function logoutAccountProfile(
  workdir: string,
  credentials?: TelegramCredentials,
): Promise<boolean> {
  const paths = workdirPaths(workdir);
  const sessionFile = path.join(paths.sessionDir, "telegram.session");
  if (!fs.existsSync(sessionFile)) {
    return false;
  }

  const client = createTelegramClient(workdir, credentials);
  try {
    await client.logOut();
    return true;
  } finally {
    await client.destroy();
  }
}

function describeProfile(
  name: string,
  workdir: string,
  isDefault: boolean,
): AccountProfile {
  const paths = workdirPaths(workdir);
  return {
    name,
    workdir,
    isDefault,
    hasConfig: fs.existsSync(paths.config),
    hasCredentials: fs.existsSync(paths.credentials),
    hasHistory: fs.existsSync(paths.history),
    hasSession: fs.existsSync(path.join(paths.sessionDir, "telegram.session")),
  };
}

function profileDataExists(workdir: string): boolean {
  const paths = workdirPaths(workdir);
  return [
    paths.config,
    paths.credentials,
    paths.history,
    paths.sessionDir,
    path.join(paths.sessionDir, "telegram.session"),
  ].some((file) => fs.existsSync(file));
}
