import { describe, expect, it, vi } from "vitest";
import { AuthSessionManager } from "./auth-session.js";

describe("AuthSessionManager", () => {
  it("issues correlated prompts, accepts the current response, and reports success", async () => {
    const manager = new AuthSessionManager(async (_credentials, { prompt }) => {
      const phone = await prompt("phone");
      expect(phone).toBe("+15550000000");
      const code = await prompt("code");
      expect(code).toBe("12345");
      return { displayName: "Test User" };
    });
    const events: unknown[] = [];
    manager.subscribe((event) => events.push(event));

    const { authId } = manager.start({ apiId: 1, apiHash: "a".repeat(32) });
    const phonePrompt = await waitForEvent(events, "auth-prompt");
    expect(phonePrompt).toMatchObject({ authId, requestId: 1, kind: "phone" });
    await manager.submit({ authId, requestId: 1, value: "+15550000000" });
    const codePrompt = await waitForEvent(events, "auth-prompt", 2);
    expect(codePrompt).toMatchObject({ authId, requestId: 2, kind: "code" });
    await manager.submit({ authId, requestId: 2, value: "12345" });
    await waitForEvent(events, "auth-finished");
    expect(events).toContainEqual({ type: "auth-finished", authId, user: { displayName: "Test User" } });
  });

  it("rejects stale request ids and issues a fresh prompt after invalid input", async () => {
    const manager = new AuthSessionManager(async (_credentials, { prompt, onInvalidCode }) => {
      await prompt("code");
      await onInvalidCode("code");
      return prompt("code").then((code) => ({ displayName: code }));
    });
    const events: unknown[] = [];
    manager.subscribe((event) => events.push(event));
    const { authId } = manager.start({ apiId: 1, apiHash: "a".repeat(32) });
    await waitForEvent(events, "auth-prompt");
    await manager.submit({ authId, requestId: 1, value: "bad" });
    const retry = await waitForEvent(events, "auth-prompt", 2);
    expect(retry).toMatchObject({ requestId: 2, kind: "code" });
    expect(() => manager.submit({ authId, requestId: 1, value: "stale" })).toThrowError(
      expect.objectContaining({ code: "AUTH_REQUEST_STALE" }),
    );
    await manager.submit({ authId, requestId: 2, value: "good" });
  });

  it("cancels a pending challenge and releases the client exactly once", async () => {
    const close = vi.fn();
    const manager = new AuthSessionManager(async (_credentials, { prompt }) => {
      try {
        await prompt("phone");
        return { displayName: "unreachable" };
      } finally {
        close();
      }
    });
    const events: unknown[] = [];
    manager.subscribe((event) => events.push(event));
    const { authId } = manager.start({ apiId: 1, apiHash: "a".repeat(32) });
    await waitForEvent(events, "auth-prompt");
    await manager.cancel(authId);
    await waitForEvent(events, "auth-cancelled");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("cancels every active attempt when the workspace or window is closed", async () => {
    const close = vi.fn();
    const manager = new AuthSessionManager(async (_credentials, { prompt }) => {
      try {
        await prompt("phone");
      } finally {
        close();
      }
    });
    const events: unknown[] = [];
    manager.subscribe((event) => events.push(event));
    const first = manager.start({ apiId: 1, apiHash: "a".repeat(32) });
    const second = manager.start({ apiId: 2, apiHash: "b".repeat(32) });
    await waitForEvent(events, "auth-prompt", 2);

    await manager.cancelAll();

    expect(close).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => (event as { type: string }).type === "auth-cancelled")).toHaveLength(2);
    expect(() => manager.submit({ authId: first.authId, requestId: 1, value: "late" })).toThrowError(
      expect.objectContaining({ code: "AUTH_ATTEMPT_NOT_FOUND" }),
    );
    expect(second.authId).not.toBe(first.authId);
  });
});

async function waitForEvent(events: unknown[], type: string, occurrence = 1): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const matches = events.filter((event) => (event as { type?: string }).type === type);
    if (matches.length >= occurrence) return matches[occurrence - 1] as Record<string, unknown>;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${type}`);
}
