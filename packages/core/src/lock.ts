import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export class WorkdirBusyError extends Error {
  readonly code = "WORKDIR_BUSY";

  constructor(workdir: string) {
    super(`Workdir is already in use: ${workdir}`);
    this.name = "WorkdirBusyError";
  }
}

export type WorkdirLock = () => void;

export function acquireWorkdirLock(workdir: string): WorkdirLock {
  const requestedRoot = path.resolve(workdir);
  fs.mkdirSync(requestedRoot, { recursive: true, mode: 0o700 });
  const workdirRoot = fs.realpathSync(requestedRoot);
  const lockPath = path.join(workdirRoot, "workdir.lock");
  const database = new Database(lockPath, { timeout: 0 });

  try {
    if (process.platform !== "win32") {
      fs.chmodSync(lockPath, 0o600);
    }
    database.pragma("busy_timeout = 0");
    database.exec("BEGIN IMMEDIATE");
  } catch (error) {
    database.close();
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error.code === "SQLITE_BUSY" || error.code === "SQLITE_LOCKED")
    ) {
      throw new WorkdirBusyError(workdirRoot);
    }
    throw error;
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    database.close();
  };
}

export async function withWorkdirLock<T>(
  workdir: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  const release = acquireWorkdirLock(workdir);
  try {
    return await operation();
  } finally {
    release();
  }
}
