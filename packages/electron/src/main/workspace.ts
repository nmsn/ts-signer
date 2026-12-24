import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  listAccountProfiles,
  createAccountProfile,
  normalizeAccountName,
  resolveAccountWorkdir,
  resolveWorkdir,
  type AccountProfile,
  loadConfig,
  saveConfig,
  signerConfigSchema,
  parseSignAt,
  type SignerConfig,
  createTelegramClient,
  logoutAccountProfile,
  loadAppCredentials,
  saveAppCredentials,
  maskAppCredentials,
  type TelegramCredentials,
  type MaskedAppCredentials,
  listDialogPage,
  type DialogPage,
  type DialogPageFilter,
  HistoryStoreNotFoundError,
  HistoryStoreWriteLockRequiredError,
  SqliteSignRecordStore,
  withWorkdirLock,
  workdirPaths,
  type DailyHistoryStatFilter,
  type RunFilter,
  type SignHistoryPage,
  type SignHistoryRun,
  type DailyHistoryStat,
  type ChatRunStatus,
} from "@ts-signer/core";
import { DEFAULT_APP_ICON, isAppIcon, type AppIcon } from "../shared/app-icon.js";
import type {
  DesktopSettings,
  WorkspaceSnapshot,
} from "../shared/workspace.js";

export class WorkspaceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

type WorkspaceSettings = {
  baseWorkdir?: string;
  activeProfile?: string;
  appIcon?: AppIcon;
};

export class WorkspaceService {
  private readonly settingsPath: string;
  private settings: Required<WorkspaceSettings>;
  private readonly dialogPageProvider: (workdir: string, credentials: TelegramCredentials | null, filter: DialogPageFilter) => Promise<DialogPage>;
  private readonly logoutProvider: (workdir: string, credentials: TelegramCredentials | null) => Promise<boolean>;
  private readonly userDataPath: string;

  constructor(options: {
    userDataPath: string;
    defaultWorkdir?: string;
    dialogPageProvider?: (workdir: string, credentials: TelegramCredentials | null, filter: DialogPageFilter) => Promise<DialogPage>;
    logoutProvider?: (workdir: string, credentials: TelegramCredentials | null) => Promise<boolean>;
  }) {
    this.userDataPath = options.userDataPath;
    this.settingsPath = path.join(options.userDataPath, "settings.json");
    this.settings = this.readSettings(options.defaultWorkdir);
    this.dialogPageProvider = options.dialogPageProvider ?? loadTelegramDialogs;
    this.logoutProvider = options.logoutProvider ?? ((workdir, credentials) => logoutAccountProfile(workdir, credentials ?? undefined));
    this.persistSettings();
  }

  getAppCredentials(): MaskedAppCredentials | null {
    const credentials = loadAppCredentials({ userDataPath: this.userDataPath });
    return credentials ? maskAppCredentials(credentials) : null;
  }

  getCredentials(): TelegramCredentials | null {
    return loadAppCredentials({ userDataPath: this.userDataPath });
  }

  saveAppCredentials(credentials: TelegramCredentials): MaskedAppCredentials {
    try {
      return maskAppCredentials(saveAppCredentials(this.userDataPath, credentials));
    } catch (error) {
      throw new WorkspaceError("CREDENTIALS_INVALID", error instanceof Error ? error.message : String(error));
    }
  }

  getSnapshot(): WorkspaceSnapshot {
    const profiles = listAccountProfiles(this.settings.baseWorkdir);
    const activeProfile = profiles.some((profile) => profile.name === this.settings.activeProfile)
      ? this.settings.activeProfile
      : "default";
    return {
      baseWorkdir: this.settings.baseWorkdir,
      activeProfile,
      activeWorkdir: resolveAccountWorkdir(this.settings.baseWorkdir, activeProfile),
      appIcon: this.settings.appIcon,
      profiles,
    };
  }

  getSettings(): DesktopSettings {
    const snapshot = this.getSnapshot();
    return {
      baseWorkdir: snapshot.baseWorkdir,
      activeProfile: snapshot.activeProfile,
      activeWorkdir: snapshot.activeWorkdir,
      appIcon: snapshot.appIcon,
    };
  }

  setAppIcon(appIcon: AppIcon): void {
    if (appIcon === this.settings.appIcon) return;
    const settings = { ...this.settings, appIcon };
    this.persistSettings(settings);
    this.settings = settings;
  }

  listProfiles(): AccountProfile[] {
    return this.getSnapshot().profiles;
  }

  getConfig(): { config: SignerConfig; revision: string | null } {
    const workdir = this.getSettings().activeWorkdir;
    const configPath = path.join(workdir, "config.json");
    if (!fs.existsSync(configPath)) {
      return {
        config: { version: 2, sign_at: "0 8 * * *", random_seconds: 0, sign_interval: 1, reply_timeout_seconds: 60, chats: [] },
        revision: null,
      };
    }
    try {
      const content = fs.readFileSync(configPath);
      return { config: loadConfig(workdir), revision: revisionOf(content) };
    } catch (error) {
      throw new WorkspaceError("CONFIG_INVALID", error instanceof Error ? error.message : String(error));
    }
  }

  updateConfig(input: { expectedRevision: string | null; config: unknown }): { config: SignerConfig; revision: string } {
    const current = this.getConfig();
    if (input.expectedRevision !== current.revision) {
      throw new WorkspaceError("CONFIG_REVISION_CONFLICT", "Configuration changed. Reload it before saving.");
    }
    let config: SignerConfig;
    try {
      config = signerConfigSchema.parse(input.config);
    } catch (error) {
      throw new WorkspaceError("CONFIG_INVALID", error instanceof Error ? error.message : String(error));
    }
    config = { ...config, sign_at: parseSignAt(config.sign_at) };
    const workdir = this.getSettings().activeWorkdir;
    saveConfig(workdir, config);
    const content = fs.readFileSync(path.join(workdir, "config.json"));
    return { config: loadConfig(workdir), revision: revisionOf(content) };
  }

  listDialogs(filter: DialogPageFilter): Promise<DialogPage> {
    return this.dialogPageProvider(this.getSettings().activeWorkdir, this.getCredentials(), filter);
  }

  async listHistory(filter: RunFilter): Promise<SignHistoryPage> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return { runs: [], total: 0, nextCursor: null };
    return this.withHistoryStore(workdir, (store) => store.queryRuns(filter));
  }

  async getHistory(runId: number): Promise<SignHistoryRun | null> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return null;
    return this.withHistoryStore(workdir, (store) => store.getRun(runId));
  }

  async getDailyStats(filter: DailyHistoryStatFilter): Promise<DailyHistoryStat[]> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return [];
    const timezone = filter.timezone ?? this.getConfig().config.timezone;
    return this.withHistoryStore(workdir, (store) => store.getDailyStats({ ...filter, timezone }));
  }

  async getChatStatuses(at = new Date()): Promise<ChatRunStatus[]> {
    const workdir = this.getSettings().activeWorkdir;
    const config = this.getConfig().config;
    if (config.chats.length === 0) return [];
    if (!fs.existsSync(workdirPaths(workdir).history)) {
      return config.chats.map((chat) => ({
        chatId: String(chat.chat_id),
        runId: null,
        executionStatus: null,
        actionStatus: null,
        confirmationStatus: null,
        error: null,
        latestReply: null,
        finishedAt: null,
        executedToday: false,
      }));
    }
    return this.withHistoryStore(workdir, (store) =>
      store.getChatStatuses(config.chats.map((chat) => String(chat.chat_id)), at, config.timezone),
    );
  }

  async getLatestFailedChatIds(): Promise<string[]> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return [];
    return this.withHistoryStore(workdir, (store) => store.getLatestFailedChatIds());
  }

  async clearHistory(): Promise<void> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return;
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try { store.clearHistory(); } finally { store.close(); }
    });
  }

  async resetCheckpoint(): Promise<void> {
    const workdir = this.getSettings().activeWorkdir;
    if (!fs.existsSync(workdirPaths(workdir).history)) return;
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try { store.resetCheckpoint(); } finally { store.close(); }
    });
  }

  private async withHistoryStore<T>(workdir: string, query: (store: SqliteSignRecordStore) => T): Promise<T> {
    try {
      const store = new SqliteSignRecordStore(workdir, { readOnly: true });
      try { return query(store); } finally { store.close(); }
    } catch (error) {
      if (!(error instanceof HistoryStoreWriteLockRequiredError)) throw error;
      return withWorkdirLock(workdir, () => {
        const store = new SqliteSignRecordStore(workdir);
        try { return query(store); } finally { store.close(); }
      });
    }
  }

  createProfile(name: string): WorkspaceSnapshot {
    try {
      createAccountProfile(this.settings.baseWorkdir, name);
      const normalized = normalizeAccountName(name);
      this.settings = { ...this.settings, activeProfile: normalized };
      this.persistSettings();
      return this.getSnapshot();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new WorkspaceError(
        message.includes("already exists") ? "PROFILE_ALREADY_EXISTS" : "INVALID_PROFILE_NAME",
        message,
      );
    }
  }

  selectProfile(name: string): WorkspaceSnapshot {
    let normalized: string;
    try {
      normalized = normalizeAccountName(name);
    } catch (error) {
      throw new WorkspaceError(
        "INVALID_PROFILE_NAME",
        error instanceof Error ? error.message : String(error),
      );
    }
    const profiles = listAccountProfiles(this.settings.baseWorkdir);
    if (!profiles.some((profile) => profile.name === normalized)) {
      throw new WorkspaceError(
        "PROFILE_NOT_FOUND",
        `Profile "${normalized}" does not exist.`,
      );
    }
    this.settings = { ...this.settings, activeProfile: normalized };
    this.persistSettings();
    return this.getSnapshot();
  }

  selectWorkdir(workdir: string): WorkspaceSnapshot {
    if (!workdir.trim()) throw new WorkspaceError("INVALID_WORKDIR", "Workdir path is required.");
    this.settings = { ...this.settings, baseWorkdir: path.resolve(workdir), activeProfile: "default" };
    this.persistSettings();
    return this.getSnapshot();
  }

  async logoutProfile(): Promise<boolean> {
    const workdir = this.getSettings().activeWorkdir;
    const credentials = this.getCredentials();
    return withWorkdirLock(workdir, () => this.logoutProvider(workdir, credentials));
  }

  private readSettings(defaultWorkdir?: string): Required<WorkspaceSettings> {
    let saved: WorkspaceSettings = {};
    if (fs.existsSync(this.settingsPath)) {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.settingsPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new WorkspaceError(
          "SETTINGS_INVALID",
          "Desktop settings must be a JSON object.",
        );
      }
      const value = parsed as Record<string, unknown>;
      if (value.baseWorkdir !== undefined && typeof value.baseWorkdir !== "string") {
        throw new WorkspaceError(
          "SETTINGS_INVALID",
          "Desktop settings contain an invalid workdir.",
        );
      }
      if (value.activeProfile !== undefined && typeof value.activeProfile !== "string") {
        throw new WorkspaceError(
          "SETTINGS_INVALID",
          "Desktop settings contain an invalid profile name.",
        );
      }
      saved = value as WorkspaceSettings;
    }
    const baseWorkdir = resolveWorkdir(saved.baseWorkdir ?? defaultWorkdir);
    let activeProfile = saved.activeProfile
      ? normalizeAccountName(saved.activeProfile)
      : "default";
    if (!listAccountProfiles(baseWorkdir).some((profile) => profile.name === activeProfile)) {
      activeProfile = "default";
    }
    const appIcon = isAppIcon(saved.appIcon) ? saved.appIcon : DEFAULT_APP_ICON;
    return { baseWorkdir, activeProfile, appIcon };
  }

  private persistSettings(settings = this.settings): void {
    fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.settingsPath}.${process.pid}.tmp`;
    fs.writeFileSync(
      temporaryPath,
      `${JSON.stringify(settings, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    fs.renameSync(temporaryPath, this.settingsPath);
    if (process.platform !== "win32") fs.chmodSync(this.settingsPath, 0o600);
  }
}

function revisionOf(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

async function loadTelegramDialogs(workdir: string, credentials: TelegramCredentials | null, filter: DialogPageFilter): Promise<DialogPage> {
  const client = createTelegramClient(workdir, credentials ?? undefined);
  try {
    await client.start();
    return await listDialogPage(client, filter);
  } finally {
    await client.destroy();
  }
}
