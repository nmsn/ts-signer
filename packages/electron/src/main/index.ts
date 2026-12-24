import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  type IpcMainInvokeEvent,
} from "electron";
import { CORE_VERSION, resolveWorkdir, createTelegramClient, startTelegramClient, SignerRuntime, SqliteSignRecordStore } from "@ts-signer/core";
import { resolve, relative, isAbsolute, sep, join } from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { WorkspaceService } from "./workspace.js";
import { IpcError, type IpcResult } from "../shared/ipc.js";
import { APP_ICON_FILES, isAppIcon, type AppIcon } from "../shared/app-icon.js";
import { AuthSessionManager } from "./auth-session.js";
import { RuntimeHost, type RuntimePort } from "./runtime-host.js";
import { parseDateFilter } from "./history-filter.js";
import { QuitGuard } from "./quit-guard.js";
import type { DialogPageFilter } from "@ts-signer/core";

function loadDevelopmentEnv(): void {
  if (!process.env.ELECTRON_RENDERER_URL) return;
  const candidates = [resolve(process.cwd(), ".env"), resolve(app.getAppPath(), ".env"), resolve(app.getAppPath(), "../../.env")];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    process.loadEnvFile(candidate);
    return;
  }
}

loadDevelopmentEnv();

protocol.registerSchemesAsPrivileged([
  {
    scheme: "ts-signer",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
    },
  },
]);

app.setName("ts-signer");

let mainWindow: BrowserWindow | undefined;
let workspace: WorkspaceService;
let authSessions: AuthSessionManager;
let runtimeHost: RuntimeHost;
let quitGuard: QuitGuard;
const appUrl = "ts-signer://app/index.html";
const smokeUserDataPath = process.env.TS_SIGNER_SMOKE_USER_DATA;
if (process.env.TS_SIGNER_SMOKE_TEST === "1" && smokeUserDataPath) {
  app.setPath("userData", resolve(smokeUserDataPath));
}

function developmentOrigin(): string | undefined {
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  return rendererUrl ? new URL(rendererUrl).origin : undefined;
}

function isTrustedRenderer(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;

  const senderUrl = new URL(frame.url);
  if (senderUrl.protocol === "ts-signer:" && senderUrl.host === "app") {
    return true;
  }
  return developmentOrigin() === senderUrl.origin;
}

function registerIpcHandlers(): void {
  handleIpc("app:get-info", () => ({
    appName: app.getName(),
    version: app.getVersion(),
    electronVersion: process.versions.electron ?? "unknown",
    coreVersion: CORE_VERSION,
  }));

  handleIpc("settings:get", () => workspace.getSettings());

  handleIpc("settings:set-app-icon", (appIcon: unknown) => {
    if (!isAppIcon(appIcon)) throw new IpcError("INVALID_ARGUMENT", "Unknown app icon.");
    workspace.setAppIcon(appIcon);
    applyDockIcon(appIcon);
  });

  handleIpc("settings:select-workdir", async () => {
    const options = { properties: ["openDirectory", "createDirectory"] as Array<"openDirectory" | "createDirectory"> };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return workspace.getSnapshot();
    await Promise.all([authSessions.cancelAll(), runtimeHost.reset()]);
    return workspace.selectWorkdir(result.filePaths[0]);
  });

  handleIpc("accounts:list", () => workspace.listProfiles());

  handleIpc("accounts:logout", async () => {
    await Promise.all([authSessions.cancelAll(), runtimeHost.reset()]);
    return { loggedOut: await workspace.logoutProfile() };
  });

  handleIpc("credentials:get", () => workspace.getAppCredentials());
  handleIpc("credentials:save", (input: unknown) => {
    const credentials = parseCredentials(input);
    const saved = workspace.saveAppCredentials(credentials);
    return saved;
  });

  handleIpc("config:get", () => workspace.getConfig());
  handleIpc("chats:status", () => workspace.getChatStatuses());
  handleIpc("chats:latest-failed", () => workspace.getLatestFailedChatIds());

  handleIpc("config:update", (input: unknown) => {
    if (!input || typeof input !== "object") throw new IpcError("INVALID_ARGUMENT", "Configuration update is required.");
    const value = input as { expectedRevision?: unknown; config?: unknown };
    if (!(value.expectedRevision === null || typeof value.expectedRevision === "string") || !value.config || typeof value.config !== "object") {
      throw new IpcError("INVALID_ARGUMENT", "Configuration update is invalid.");
    }
    const updated = workspace.updateConfig({ expectedRevision: value.expectedRevision, config: value.config });
    runtimeHost.reloadConfig(updated.config);
    return updated;
  });

  handleIpc("scheduler:get-status", () => runtimeHost.getSnapshot());
  handleIpc("scheduler:start", () => runtimeHost.startScheduler());
  handleIpc("scheduler:stop", () => runtimeHost.stopScheduler());
  handleIpc("runs:start", () => runtimeHost.startRun());
  handleIpc("runs:rerun-chats", (chatIds: unknown) => {
    if (!Array.isArray(chatIds) || chatIds.length === 0 || chatIds.some((chatId) => typeof chatId !== "string" || !chatId.trim())) {
      throw new IpcError("INVALID_ARGUMENT", "At least one chat ID is required.");
    }
    return runtimeHost.rerunChats(chatIds.map((chatId) => chatId.trim()));
  });
  handleIpc("runs:cancel", (runId: unknown) => {
    if (!Number.isInteger(runId) || Number(runId) < 1) throw new IpcError("INVALID_ARGUMENT", "Run ID must be a positive integer.");
    return { cancelled: runtimeHost.cancelRun(Number(runId)) };
  });

  handleIpc("history:list", (input: unknown) => {
    const filter = parseDateFilter(input);
    return workspace.listHistory(filter as import("@ts-signer/core").RunFilter);
  });
  handleIpc("history:get", (runId: unknown) => {
    if (!Number.isInteger(runId) || Number(runId) < 1) throw new IpcError("INVALID_ARGUMENT", "History run ID must be a positive integer.");
    return workspace.getHistory(Number(runId));
  });
  handleIpc("stats:daily", (input: unknown) => {
    const filter = parseDateFilter(input);
    if (filter.chatId !== undefined && typeof filter.chatId !== "string") throw new IpcError("INVALID_ARGUMENT", "Chat ID must be text.");
    if (filter.timezone !== undefined && typeof filter.timezone !== "string") throw new IpcError("INVALID_ARGUMENT", "Timezone must be text.");
    return workspace.getDailyStats(filter as import("@ts-signer/core").DailyHistoryStatFilter);
  });
  handleIpc("history:clear", () => workspace.clearHistory());
  handleIpc("history:reset-checkpoint", () => workspace.resetCheckpoint());

  handleIpc("dialogs:list", (input: unknown) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new IpcError("INVALID_ARGUMENT", "Dialog page filter is required.");
    const filter = input as { limit?: unknown; search?: unknown; cursor?: unknown };
    if (filter.limit !== undefined && (!Number.isInteger(filter.limit) || Number(filter.limit) < 1 || Number(filter.limit) > 100)) {
      throw new IpcError("INVALID_ARGUMENT", "Dialog page limit must be between 1 and 100.");
    }
    if (filter.search !== undefined && typeof filter.search !== "string") throw new IpcError("INVALID_ARGUMENT", "Dialog search must be text.");
    return workspace.listDialogs(filter as import("@ts-signer/core").DialogPageFilter);
  });

  handleIpc("accounts:create", (name: unknown) => {
    if (typeof name !== "string") {
      throw new IpcError("INVALID_ARGUMENT", "Profile name must be a string.");
    }
    return workspace.createProfile(name);
  });

  handleIpc("accounts:select", async (name: unknown) => {
    if (typeof name !== "string") {
      throw new IpcError("INVALID_ARGUMENT", "Profile name must be a string.");
    }
    await Promise.all([authSessions.cancelForProfile(workspace.getSettings().activeProfile), runtimeHost.reset()]);
    return workspace.selectProfile(name);
  });

  handleIpc("auth:start", (input: unknown) => {
    const provided = input === undefined ? undefined : parseCredentials(input);
    const credentials = provided ?? workspace.getCredentials();
    if (!credentials) {
      throw new IpcError("CREDENTIALS_REQUIRED", "Enter the Telegram API ID and API hash first.");
    }
    if (provided) workspace.saveAppCredentials(provided);
    return authSessions.start(credentials, workspace.getSettings().activeProfile);
  });

  handleIpc("auth:submit", (input: unknown) => {
    if (!input || typeof input !== "object") throw new IpcError("INVALID_ARGUMENT", "A login response is required.");
    const value = input as { authId?: unknown; requestId?: unknown; value?: unknown };
    if (typeof value.authId !== "string" || !Number.isInteger(value.requestId) || typeof value.value !== "string") {
      throw new IpcError("INVALID_ARGUMENT", "The login response is invalid.");
    }
    authSessions.submit({ authId: value.authId, requestId: Number(value.requestId), value: value.value });
  });

  handleIpc("auth:cancel", (authId: unknown) => {
    if (typeof authId !== "string") throw new IpcError("INVALID_ARGUMENT", "Login attempt ID is required.");
    return authSessions.cancel(authId);
  });
}

function parseCredentials(input: unknown): { apiId: number; apiHash: string } {
  if (!input || typeof input !== "object") {
    throw new IpcError("INVALID_ARGUMENT", "Telegram credentials are required.");
  }
  const value = input as { apiId?: unknown; apiHash?: unknown };
  const apiHash = typeof value.apiHash === "string" ? value.apiHash.trim() : "";
  if (!Number.isInteger(value.apiId) || Number(value.apiId) < 1 || !/^[0-9a-f]{32}$/i.test(apiHash)) {
    throw new IpcError("INVALID_ARGUMENT", "Enter a numeric API ID and a 32-character API hash.");
  }
  return { apiId: Number(value.apiId), apiHash };
}

function handleIpc<T>(
  channel: string,
  handler: (...args: unknown[]) => T | Promise<T>,
): void {
  ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
    try {
      assertTrustedRenderer(event);
      return { ok: true, value: await handler(...args) };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: ipcErrorCode(error),
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  });
}

function ipcErrorCode(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code
  ) {
    return error.code;
  }
  return "INTERNAL_ERROR";
}

function assertTrustedRenderer(event: IpcMainInvokeEvent): void {
  if (!isTrustedRenderer(event)) {
    throw new IpcError("UNTRUSTED_RENDERER", "Untrusted renderer");
  }
}

async function registerAppProtocol(): Promise<void> {
  const rendererRoot = resolve(app.getAppPath(), "out/renderer");

  await protocol.handle("ts-signer", (request) => {
    const requestUrl = new URL(request.url);
    if (requestUrl.host !== "app") {
      return new Response("Not found", { status: 404 });
    }

    let rendererPath: string;
    try {
      const pathname = decodeURIComponent(requestUrl.pathname);
      rendererPath = resolve(rendererRoot, `.${pathname}`);
    } catch {
      return new Response("Not found", { status: 404 });
    }

    const pathFromRoot = relative(rendererRoot, rendererPath);
    if (pathFromRoot.startsWith(`..${sep}`) || pathFromRoot === ".." || isAbsolute(pathFromRoot)) {
      return new Response("Not found", { status: 404 });
    }

    return net.fetch(pathToFileURL(rendererPath).href);
  });
}

function createMainWindow(): BrowserWindow {
  const preloadPath = resolve(app.getAppPath(), "out/preload/index.cjs");
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 620,
    show: process.env.TS_SIGNER_SMOKE_TEST !== "1",
    backgroundColor: "#0a0b0d",
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.on("preload-error", (_event, preloadPath, error) => {
    console.error(`Failed to load preload at ${preloadPath}`, error);
  });
  window.webContents.on("did-fail-load", (_event, errorCode, description, targetUrl) => {
    console.error(`Failed to load renderer ${targetUrl} (${errorCode})`, description);
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = undefined;
    void authSessions?.cancelAll();
  });

  const allowedOrigin = developmentOrigin() ?? "ts-signer://app";
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (new URL(targetUrl).origin !== allowedOrigin) {
      event.preventDefault();
    }
  });

  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  void (rendererUrl ? window.loadURL(rendererUrl) : window.loadURL(appUrl));
  return window;
}

function applyDockIcon(appIcon: AppIcon): void {
  if (!app.dock) return;
  const directory = app.isPackaged ? "out/renderer" : "src/renderer/public";
  const png = fs.readFileSync(resolve(app.getAppPath(), directory, APP_ICON_FILES[appIcon]));
  app.dock.setIcon(nativeImage.createFromBuffer(png));
}

app.whenReady().then(async () => {
  await registerAppProtocol();
  workspace = new WorkspaceService({
    userDataPath: app.getPath("userData"),
    defaultWorkdir: resolveWorkdir(process.env.TS_SIGNER_WORKDIR),
    ...(process.env.TS_SIGNER_SMOKE_FAKE_LOGOUT === "1" ? { logoutProvider: async (workdir: string, _credentials) => {
      const sessionFile = join(workdir, "session", "telegram.session");
      if (!fs.existsSync(sessionFile)) return false;
      fs.rmSync(sessionFile, { force: true });
      return true;
    } } : {}),
    ...(process.env.TS_SIGNER_SMOKE_FAKE_DIALOGS === "1" ? { dialogPageProvider: async (_workdir, _credentials, filter: DialogPageFilter) => {
      const all = Array.from({ length: 500 }, (_, index) => ({
        id: -100000 - index,
        name: `测试群组 ${String(index + 1).padStart(3, "0")}`,
        type: "group" as const,
      })).filter((dialog) => !filter.search || `${dialog.name} ${dialog.id}`.toLocaleLowerCase().includes(filter.search.toLocaleLowerCase()));
      const limit = filter.limit ?? 50;
      const offset = filter.cursor?.offsetId ?? 0;
      const dialogs = all.slice(offset, offset + limit);
      const nextOffset = offset + dialogs.length;
      return {
        dialogs,
        nextCursor: nextOffset < all.length ? { offsetDate: "2026-12-18T00:00:00.000Z", offsetId: nextOffset, peerId: -100000 - nextOffset } : null,
      };
    } } : {}),
  });
  applyDockIcon(workspace.getSettings().appIcon);
  authSessions = new AuthSessionManager(async (credentials, callbacks) => {
    const workdir = workspace.getSettings().activeWorkdir;
    if (process.env.TS_SIGNER_SMOKE_FAKE_AUTH === "1") {
      await callbacks.prompt("phone");
      callbacks.onCodeSent({ type: "app", timeout: 60, length: 5 });
      await callbacks.prompt("code");
      callbacks.onInvalidCode("code");
      await callbacks.prompt("code");
      await callbacks.prompt("password");
      return { id: 42, firstName: "Smoke User" };
    }
    const client = createTelegramClient(workdir, credentials);
    try {
      return await startTelegramClient(client, callbacks);
    } finally {
      await client.destroy();
    }
  });
  authSessions.subscribe((event) => mainWindow?.webContents.send("auth:event", event));
  runtimeHost = new RuntimeHost(() => process.env.TS_SIGNER_SMOKE_FAKE_RUNTIME === "1"
    ? createSmokeRuntime(workspace.getSettings().activeWorkdir)
    : new SignerRuntime({ workdir: workspace.getSettings().activeWorkdir, config: workspace.getConfig().config, credentials: workspace.getCredentials() ?? undefined }));
  runtimeHost.subscribe((event) => mainWindow?.webContents.send("runtime:event", event));
  quitGuard = new QuitGuard({
    getActiveRun: () => {
      const active = runtimeHost.getSnapshot().status.activeRun;
      return active ? { runId: active.runId, completedChats: active.completedChats, totalChats: active.totalChats } : null;
    },
    confirm: async (message) => {
      const options = { type: "warning" as const, buttons: ["继续运行", "取消并退出"], defaultId: 0, cancelId: 0, message };
      const result = await dialog.showMessageBox(options);
      return result.response === 1;
    },
    shutdown: async () => {
      await authSessions.cancelAll();
      await runtimeHost.close();
    },
  });
  registerIpcHandlers();
  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

function createSmokeRuntime(workdir: string): RuntimePort {
  const listeners = new Set<(event: unknown) => void>();
  let status = { phase: "idle", account: null, nextRunAt: null, activeRun: null, lastRun: null, errorCode: null } as import("@ts-signer/core").RuntimeStatus;
  const publish = () => { for (const listener of listeners) listener({ type: "runtime-status", status }); };
  const persistRerun = (chatIds: string[]) => {
    const store = new SqliteSignRecordStore(workdir);
    try {
      const at = new Date();
      const runId = store.beginRun(at, "manual");
      const chats = chatIds.map((chatId, position) => ({ chatId, position, success: true, actions: [{ action: { type: "send_text" as const, text: "签到" }, success: true }], replies: [] }));
      for (const chat of chats) store.recordChat(runId, chat, at, at);
      store.finishRun(runId, { skipped: false, success: true, chats }, at, { advanceCheckpoint: false });
      return runId;
    } finally { store.close(); }
  };
  return {
    getStatus: () => status,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    startScheduler: async () => { status = { ...status, phase: "scheduled" }; publish(); },
    stopScheduler: async () => { status = { ...status, phase: "idle" }; publish(); },
    runOnce: async () => {
      const runId = 42;
      status = { ...status, phase: "running", activeRun: { runId, trigger: "manual", currentChatId: "-100001", completedChats: 0, totalChats: 1, cancelRequested: false } };
      publish();
      for (const listener of listeners) listener({ type: "run-started", runId, trigger: "manual", startedAt: new Date(), chatCount: 1 });
      return { runId, result: new Promise(() => {}) };
    },
    rerunChats: async (chatIds: string[]) => {
      const runId = persistRerun(chatIds);
      status = { ...status, phase: "running", activeRun: { runId, trigger: "manual", currentChatId: chatIds[0] ?? null, completedChats: 0, totalChats: chatIds.length, cancelRequested: false } };
      publish();
      for (const listener of listeners) listener({ type: "run-started", runId, trigger: "manual", startedAt: new Date(), chatCount: chatIds.length });
      return { runId, result: new Promise(() => {}) };
    },
    cancelRun: (runId) => {
      if (status.activeRun?.runId !== runId) return false;
      status = { ...status, phase: "idle", activeRun: null };
      publish();
      return true;
    },
    reloadConfig: () => {},
    close: async () => { status = { ...status, phase: "idle", activeRun: null }; },
  };
}

app.on("before-quit", (event) => {
  if (!quitGuard || quitGuard.isQuitting) return;
  event.preventDefault();
  void quitGuard.requestQuit().then((accepted) => {
    if (accepted) setImmediate(() => app.quit());
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
