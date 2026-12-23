import { describe, expect, it, vi } from "vitest";
import { QuitGuard } from "./quit-guard.js";

describe("QuitGuard", () => {
  it("quits immediately when no run is active", async () => {
    const shutdown = vi.fn(async () => {});
    const confirm = vi.fn(async () => true);
    const guard = new QuitGuard({ getActiveRun: () => null, confirm, shutdown });

    await expect(guard.requestQuit()).resolves.toBe(true);

    expect(confirm).not.toHaveBeenCalled();
    expect(shutdown).toHaveBeenCalledOnce();
    expect(guard.isQuitting).toBe(true);
  });

  it("asks before cancelling an active run and keeps running when the user declines", async () => {
    const shutdown = vi.fn(async () => {});
    const confirm = vi.fn(async () => false);
    const guard = new QuitGuard({
      getActiveRun: () => ({ runId: 7, completedChats: 2, totalChats: 5 }),
      confirm,
      shutdown,
    });

    await expect(guard.requestQuit()).resolves.toBe(false);

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("2/5"));
    expect(shutdown).not.toHaveBeenCalled();
    expect(guard.isQuitting).toBe(false);
  });

  it("cancels the run and releases resources when the user accepts", async () => {
    const shutdown = vi.fn(async () => {});
    const guard = new QuitGuard({
      getActiveRun: () => ({ runId: 7, completedChats: 2, totalChats: 5 }),
      confirm: async () => true,
      shutdown,
    });

    await expect(guard.requestQuit()).resolves.toBe(true);

    expect(shutdown).toHaveBeenCalledOnce();
    expect(guard.isQuitting).toBe(true);
  });

  it("does not run shutdown twice when quit is requested repeatedly", async () => {
    const shutdown = vi.fn(async () => {});
    const guard = new QuitGuard({ getActiveRun: () => null, confirm: async () => true, shutdown });

    await Promise.all([guard.requestQuit(), guard.requestQuit()]);

    expect(shutdown).toHaveBeenCalledOnce();
  });

  it("keeps running when the confirmation dialog fails instead of hanging the quit", async () => {
    const shutdown = vi.fn(async () => {});
    const guard = new QuitGuard({
      getActiveRun: () => ({ runId: 7, completedChats: 1, totalChats: 3 }),
      confirm: async () => { throw new Error("dialog parent destroyed"); },
      shutdown,
    });

    await expect(guard.requestQuit()).resolves.toBe(false);
    expect(shutdown).not.toHaveBeenCalled();
    expect(guard.isQuitting).toBe(false);
  });

  it("still allows quitting when resource shutdown fails, so the app cannot get stuck", async () => {
    const guard = new QuitGuard({
      getActiveRun: () => null,
      confirm: async () => true,
      shutdown: async () => { throw new Error("close failed"); },
    });

    await expect(guard.requestQuit()).resolves.toBe(true);
    expect(guard.isQuitting).toBe(true);
  });
});
