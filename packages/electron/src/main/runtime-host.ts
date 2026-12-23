import type { RuntimeStatus, SignerConfig } from "@ts-signer/core";

export type SequencedRuntimeEvent = { sequence: number; event: unknown };
export type RuntimeSnapshot = {
  status: RuntimeStatus;
  latestEventSequence: number;
  events: SequencedRuntimeEvent[];
};

export type RuntimePort = {
  getStatus(): RuntimeStatus;
  subscribe(listener: (event: unknown) => void): () => void;
  startScheduler(): Promise<void>;
  stopScheduler(): Promise<void>;
  runOnce(options?: { force?: boolean; trigger?: "scheduled" | "manual" }): Promise<{ runId: number | null; result: Promise<unknown> }>;
  rerunChats(chatIds: string[]): Promise<{ runId: number | null; result: Promise<unknown> }>;
  cancelRun(runId?: number): boolean;
  reloadConfig(config: SignerConfig): void;
  close(): Promise<void>;
};

const emptyStatus: RuntimeStatus = {
  phase: "idle",
  account: null,
  nextRunAt: null,
  activeRun: null,
  lastRun: null,
  errorCode: null,
};

export class RuntimeHost {
  private runtime?: RuntimePort;
  private unsubscribeRuntime?: () => void;
  private sequence = 0;
  private readonly recentEvents: SequencedRuntimeEvent[] = [];
  private readonly listeners = new Set<(event: SequencedRuntimeEvent) => void>();

  constructor(private readonly createRuntime: () => RuntimePort) {}

  getSnapshot(): RuntimeSnapshot {
    return {
      status: this.runtime?.getStatus() ?? emptyStatus,
      latestEventSequence: this.sequence,
      events: [...this.recentEvents],
    };
  }

  subscribe(listener: (event: SequencedRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async startScheduler(): Promise<RuntimeSnapshot> {
    await this.ensureRuntime().startScheduler();
    return this.getSnapshot();
  }

  async stopScheduler(): Promise<RuntimeSnapshot> {
    await this.runtime?.stopScheduler();
    return this.getSnapshot();
  }

  async startRun(): Promise<{ runId: number | null }> {
    const handle = await this.ensureRuntime().runOnce({ force: true, trigger: "manual" });
    void handle.result.catch(() => {});
    return { runId: handle.runId };
  }

  async rerunChats(chatIds: string[]): Promise<{ runId: number | null }> {
    const handle = await this.ensureRuntime().rerunChats(chatIds);
    void handle.result.catch(() => {});
    return { runId: handle.runId };
  }

  cancelRun(runId: number): boolean {
    return this.runtime?.cancelRun(runId) ?? false;
  }

  reloadConfig(config: SignerConfig): void {
    this.runtime?.reloadConfig(config);
  }

  async reset(): Promise<void> {
    this.unsubscribeRuntime?.();
    this.unsubscribeRuntime = undefined;
    const runtime = this.runtime;
    this.runtime = undefined;
    await runtime?.close();
    this.recentEvents.length = 0;
  }

  async close(): Promise<void> {
    await this.reset();
    this.listeners.clear();
  }

  private ensureRuntime(): RuntimePort {
    if (!this.runtime) {
      this.runtime = this.createRuntime();
      this.unsubscribeRuntime = this.runtime.subscribe((event) => this.publish(event));
    }
    return this.runtime;
  }

  private publish(event: unknown): void {
    const sequenced = { sequence: ++this.sequence, event };
    this.recentEvents.push(sequenced);
    if (this.recentEvents.length > 500) this.recentEvents.shift();
    for (const listener of this.listeners) listener(sequenced);
  }
}
