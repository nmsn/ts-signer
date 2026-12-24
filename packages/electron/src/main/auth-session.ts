import { randomUUID } from "node:crypto";
import type { AuthCodeDelivery, AuthPromptKind } from "@ts-signer/core";
import type { TelegramCredentialsInput } from "../shared/workspace.js";

export type AuthSessionEvent =
  | { type: "auth-prompt"; authId: string; requestId: number; kind: AuthPromptKind }
  | { type: "auth-code-sent"; authId: string; delivery: AuthCodeDelivery }
  | { type: "auth-invalid"; authId: string; kind: "code" | "password" }
  | { type: "auth-finished"; authId: string; user: unknown }
  | { type: "auth-failed"; authId: string; message: string }
  | { type: "auth-cancelled"; authId: string };

type AuthCallbacks = {
  prompt(kind: AuthPromptKind): Promise<string>;
  onCodeSent(delivery: AuthCodeDelivery): void;
  onInvalidCode(kind: "code" | "password"): void;
  signal: AbortSignal;
};

type Attempt = {
  authId: string;
  profile: string;
  controller: AbortController;
  requestId: number;
  pending?: { requestId: number; resolve(value: string): void; reject(error: Error): void };
  task: Promise<void>;
};

export class AuthSessionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AuthSessionError";
  }
}

export class AuthSessionManager {
  private readonly listeners = new Set<(event: AuthSessionEvent) => void>();
  private readonly attempts = new Map<string, Attempt>();

  constructor(
    private readonly execute: (credentials: TelegramCredentialsInput, callbacks: AuthCallbacks) => Promise<unknown>,
  ) {}

  subscribe(listener: (event: AuthSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(credentials: TelegramCredentialsInput, profile = ""): { authId: string } {
    const authId = randomUUID();
    const controller = new AbortController();
    const attempt: Attempt = {
      authId,
      profile,
      controller,
      requestId: 0,
      task: Promise.resolve(),
    };
    this.attempts.set(authId, attempt);
    attempt.task = this.execute(credentials, {
      signal: controller.signal,
      prompt: (kind) => this.requestPrompt(attempt, kind),
      onCodeSent: (delivery) => this.publish({ type: "auth-code-sent", authId, delivery }),
      onInvalidCode: (kind) => this.publish({ type: "auth-invalid", authId, kind }),
    }).then((user) => {
      if (!controller.signal.aborted) this.publish({ type: "auth-finished", authId, user });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        this.publish({ type: "auth-failed", authId, message: error instanceof Error ? error.message : String(error) });
      }
    }).finally(() => {
      this.attempts.delete(authId);
    });
    return { authId };
  }

  submit(input: { authId: string; requestId: number; value: string }): void {
    const attempt = this.attempts.get(input.authId);
    if (!attempt) throw new AuthSessionError("AUTH_ATTEMPT_NOT_FOUND", "Login attempt is no longer active.");
    const pending = attempt.pending;
    if (!pending || pending.requestId !== input.requestId) {
      throw new AuthSessionError("AUTH_REQUEST_STALE", "This login prompt has expired. Use the latest prompt.");
    }
    attempt.pending = undefined;
    pending.resolve(input.value);
  }

  async cancel(authId: string): Promise<void> {
    const attempt = this.attempts.get(authId);
    if (!attempt) return;
    attempt.controller.abort();
    attempt.pending?.reject(new AuthSessionError("AUTH_CANCELLED", "Login was cancelled."));
    attempt.pending = undefined;
    await attempt.task;
    this.publish({ type: "auth-cancelled", authId });
  }

  async cancelAll(): Promise<void> {
    await Promise.all([...this.attempts.keys()].map((authId) => this.cancel(authId)));
  }

  async cancelForProfile(profile: string): Promise<void> {
    const authIds = [...this.attempts.values()]
      .filter((attempt) => attempt.profile === profile)
      .map((attempt) => attempt.authId);
    await Promise.all(authIds.map((authId) => this.cancel(authId)));
  }

  private requestPrompt(attempt: Attempt, kind: AuthPromptKind): Promise<string> {
    if (attempt.controller.signal.aborted) {
      return Promise.reject(new AuthSessionError("AUTH_CANCELLED", "Login was cancelled."));
    }
    const requestId = ++attempt.requestId;
    return new Promise((resolve, reject) => {
      attempt.pending = { requestId, resolve, reject };
      this.publish({ type: "auth-prompt", authId: attempt.authId, requestId, kind });
    });
  }

  private publish(event: AuthSessionEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
