import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  protocol,
  type IpcMainInvokeEvent,
} from "electron";
import { CORE_VERSION, resolveWorkdir, saveCredentials, createTelegramClient, startTelegramClient } from "@ts-signer/core";
import { resolve, relative, isAbsolute, sep, join } from "node:path";
import { pathToFileURL } from "node:url";
import { WorkspaceService } from "./workspace.js";
import { IpcError, type IpcResult } from "../shared/ipc.js";
import { AuthSessionManager } from "./auth-session.js";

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

  handleIpc("accounts:list", () => workspace.listProfiles());

  handleIpc("accounts:create", (name: unknown) => {
    if (typeof name !== "string") {
      throw new IpcError("INVALID_ARGUMENT", "Profile name must be a string.");
    }
    return workspace.createProfile(name);
  });

  handleIpc("accounts:select", (name: unknown) => {
    if (typeof name !== "string") {
      throw new IpcError("INVALID_ARGUMENT", "Profile name must be a string.");
    }
    return authSessions.cancelAll().then(() => workspace.selectProfile(name));
  });

  handleIpc("auth:start", (input: unknown) => {
    if (!input || typeof input !== "object") throw new IpcError("INVALID_ARGUMENT", "Telegram credentials are required.");
    const credentials = input as { apiId?: unknown; apiHash?: unknown };
    if (!Number.isInteger(credentials.apiId) || Number(credentials.apiId) < 1 || typeof credentials.apiHash !== "string" || !credentials.apiHash.trim()) {
      throw new IpcError("INVALID_ARGUMENT", "Enter a valid API ID and API hash.");
    }
    return authSessions.start({ apiId: Number(credentials.apiId), apiHash: credentials.apiHash.trim() });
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

app.whenReady().then(async () => {
  await registerAppProtocol();
  workspace = new WorkspaceService({
    userDataPath: app.getPath("userData"),
    defaultWorkdir: resolveWorkdir(process.env.TS_SIGNER_WORKDIR),
  });
  authSessions = new AuthSessionManager(async (credentials, callbacks) => {
    const workdir = workspace.getSettings().activeWorkdir;
    saveCredentials(workdir, credentials);
    if (process.env.TS_SIGNER_SMOKE_FAKE_AUTH === "1") {
      await callbacks.prompt("phone");
      callbacks.onCodeSent({ type: "app", timeout: 60, length: 5 });
      await callbacks.prompt("code");
      callbacks.onInvalidCode("code");
      await callbacks.prompt("code");
      await callbacks.prompt("password");
      return { id: 42, firstName: "Smoke User" };
    }
    const client = createTelegramClient(workdir);
    try {
      return await startTelegramClient(client, callbacks);
    } finally {
      await client.destroy();
    }
  });
  authSessions.subscribe((event) => mainWindow?.webContents.send("auth:event", event));
  registerIpcHandlers();
  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  void authSessions?.cancelAll();
  if (process.platform !== "darwin") {
    app.quit();
  }
});
