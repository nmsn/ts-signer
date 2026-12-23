import { describe, expect, it, vi } from "vitest";
import type { RuntimeStatus } from "@ts-signer/core";
import { RuntimeHost, type RuntimePort } from "./runtime-host.js";

function fakeRuntime(): RuntimePort {
  const listeners = new Set<(event: unknown) => void>();
  let status: RuntimeStatus = { phase: "idle", account: null, nextRunAt: null, activeRun: null, lastRun: null, errorCode: null };
  return {
    getStatus: () => status,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    startScheduler: vi.fn(async () => { status = { ...status, phase: "scheduled" }; for (const listener of listeners) listener({ type: "runtime-status", status }); }),
    stopScheduler: vi.fn(async () => {}),
    runOnce: vi.fn(async () => { status = { ...status, phase: "running", activeRun: { runId: 73, trigger: "manual", currentChatId: null, completedChats: 0, totalChats: 1, cancelRequested: false } }; return { runId: 73, result: Promise.resolve({ success: true }) }; }),
    cancelRun: vi.fn((runId) => status.activeRun?.runId === runId),
    reloadConfig: vi.fn(),
    close: vi.fn(async () => {}),
  };
}

describe("RuntimeHost", () => {
  it("returns a sequenced snapshot and replays recent events after renderer resubscription", async () => {
    const runtime = fakeRuntime();
    const host = new RuntimeHost(() => runtime);
    const events: unknown[] = [];
    const unsubscribe = host.subscribe((event) => events.push(event));
    await host.startScheduler();
    const snapshot = host.getSnapshot();
    expect(snapshot.status.phase).toBe("scheduled");
    expect(snapshot.latestEventSequence).toBe(1);
    unsubscribe();

    const restored = host.getSnapshot();
    expect(restored.events).toHaveLength(1);
    expect(restored.events[0]).toMatchObject({ sequence: 1, event: { type: "runtime-status" } });
    expect(events).toHaveLength(1);
  });

  it("returns a run ID and only cancels the matching active run", async () => {
    const runtime = fakeRuntime();
    const host = new RuntimeHost(() => runtime);
    const run = await host.startRun();
    expect(run.runId).toBe(73);
    expect(host.cancelRun(72)).toBe(false);
    expect(host.cancelRun(73)).toBe(true);
    expect(runtime.cancelRun).toHaveBeenCalledWith(73);
  });

  it("reruns selected chats through the active runtime", async () => {
    const runtime = fakeRuntime();
    runtime.rerunChats = vi.fn(async (chatIds: string[]) => ({ runId: 74, result: Promise.resolve({ success: true, chatIds }) }));
    const host = new RuntimeHost(() => runtime);

    await expect(host.rerunChats(["-1001", "-1002"])).resolves.toEqual({ runId: 74 });
    expect(runtime.rerunChats).toHaveBeenCalledWith(["-1001", "-1002"]);
  });

  it("closes the profile runtime before switching to another one", async () => {
    const runtime = fakeRuntime();
    const host = new RuntimeHost(() => runtime);
    await host.startScheduler();
    await host.reset();
    expect(runtime.close).toHaveBeenCalledOnce();
    expect(host.getSnapshot().latestEventSequence).toBe(1);
    expect(host.getSnapshot().events).toHaveLength(0);
  });
});
