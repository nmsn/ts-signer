export type ActiveRunSummary = {
  runId: number;
  completedChats: number;
  totalChats: number;
};

export type QuitGuardOptions = {
  getActiveRun(): ActiveRunSummary | null;
  confirm(message: string): Promise<boolean>;
  shutdown(): Promise<void>;
};

export class QuitGuard {
  private quitting = false;
  private pending?: Promise<boolean>;

  constructor(private readonly options: QuitGuardOptions) {}

  get isQuitting(): boolean {
    return this.quitting;
  }

  requestQuit(): Promise<boolean> {
    if (this.quitting) return Promise.resolve(true);
    this.pending ??= this.run().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async run(): Promise<boolean> {
    const activeRun = this.options.getActiveRun();
    if (activeRun) {
      let accepted: boolean;
      try {
        accepted = await this.options.confirm(
          `有一轮运行正在进行（${activeRun.completedChats}/${activeRun.totalChats}）。退出会取消该轮次并释放资源，是否继续？`,
        );
      } catch {
        return false;
      }
      if (!accepted) return false;
    }
    try {
      await this.options.shutdown();
    } catch (error) {
      console.error("Failed to release resources before quitting", error);
    }
    this.quitting = true;
    return true;
  }
}
