import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  protocol,
  type IpcMainInvokeEvent,
} from "electron";
import { CORE_VERSION } from "@ts-signer/core";
import { resolve, relative, isAbsolute, sep, join } from "node:path";
import { pathToFileURL } from "node:url";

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
  ipcMain.handle("app:get-info", (event) => {
    if (!isTrustedRenderer(event)) {
      throw new Error("Untrusted renderer");
    }

    return {
      appName: app.getName(),
      version: app.getVersion(),
      electronVersion: process.versions.electron ?? "unknown",
      coreVersion: CORE_VERSION,
    };
  });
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
  registerIpcHandlers();
  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
