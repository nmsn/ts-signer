import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SqliteSignRecordStore, withWorkdirLock } from "@ts-signer/core";

const require = createRequire(import.meta.url);
const electronBinary = require("electron") as string;
const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const electronViteCli = path.join(
  packageRoot,
  "node_modules/electron-vite/bin/electron-vite.js",
);
const coreEntry = path.resolve(packageRoot, "../core/dist/index.js");
const versionOneFixture = path.resolve(packageRoot, "test/fixtures/v1-workdir");
const packagedAppExecutable = path.resolve(
  packageRoot,
  "release/mac-arm64/ts-signer.app/Contents/MacOS/ts-signer",
);
const runningChildren: ChildProcess[] = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const child of runningChildren.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    terminateProcessTree(child, "SIGTERM");
    await Promise.race([
      new Promise<void>((resolve) => child.once("exit", () => resolve())),
      delay(3_000).then(() => {
        terminateProcessTree(child, "SIGKILL");
      }),
    ]);
  }
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("Electron Phase 0", () => {
  it("starts a renderer that can call an allowlisted main-process method through preload", async () => {
    const browserWindowResult = await launchDesktopSmoke(electronBinary, packageRoot);

    expect(browserWindowResult.appName).toBe("ts-signer");
    expect(browserWindowResult.version).toBe("0.1.0");
    expect(browserWindowResult.coreVersion).toBe("0.1.0");
    expect(browserWindowResult.electronVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(browserWindowResult.exposesNodeGlobals).toBe(false);
    expect(browserWindowResult.hasAppIcon).toBe(true);
    expect(browserWindowResult.appIconFile).toBe("/app-icon.png");
    expect(browserWindowResult.workspace?.activeProfile).toBe("default");
    expect(browserWindowResult.workspace?.profiles.map((profile) => profile.name)).toContain("default");
  }, 30_000);

  it("switches pages from the sidebar and renders prototype-style switches", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-navigation-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-navigation-data-");
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: [{ chat_id: "-1001", name: "switch group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] }],
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callNavigationFlow(target.webSocketDebuggerUrl);
    expect(result.sidebarVisible).toBe(true);
    expect(result.dashboardVisible).toBe(true);
    expect(result.groupsHiddenInitially).toBe(true);
    expect(result.activeNavAfterClick).toBe("groups");
    expect(result.groupsVisibleAfterClick).toBe(true);
    expect(result.dashboardHiddenAfterClick).toBe(true);
    expect(result.switchChecked).toBe("true");
    expect(result.switchTurnedOff).toBe("false");
  }, 30_000);

  it("creates and selects a profile through the renderer preload bridge", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-profile-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-profile-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, [
      "--no-sandbox",
      "--disable-gpu",
      "--remote-allow-origins=*",
      `--remote-debugging-port=${remoteDebuggingPort}`,
      `--user-data-dir=${userDataPath}`,
      packageRoot,
    ], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callProfileCreation(target.webSocketDebuggerUrl, "personal");
    expect(result.activeProfile).toBe("personal");
    expect(result.profiles.map((profile) => profile.name)).toContain("personal");
  }, 30_000);

  it("renders shadcn controls for profile, chat enablement, and schedule numbers", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-controls-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-controls-data-");
    await fs.mkdir(path.join(workdir, "accounts", "personal"), { recursive: true });
    const controlConfig = JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: [{ chat_id: "-1001", name: "control group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] }],
    });
    await fs.writeFile(path.join(workdir, "config.json"), controlConfig);
    await fs.writeFile(path.join(workdir, "accounts", "personal", "config.json"), controlConfig);
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callControlMigrationFlow(target.webSocketDebuggerUrl);
    expect(result.profileRole).toBe("combobox");
    expect(result.profileSlot).toBe("select-trigger");
    expect(result.activeProfile).toBe("personal");
    expect(result.switchSlot).toBe("switch");
    expect(result.switchBefore).toBe("true");
    expect(result.switchAfter).toBe("false");
    expect(result.inputSlots).toEqual(["input-group-control", "input-group-control", "input-group-control"]);
    expect(result.stepperSlots).toEqual(["input-group", "input-group", "input-group"]);
    expect(result.stepperButtons).toEqual(["减 群间隔", "加 群间隔", "减 随机延迟", "加 随机延迟", "减 回复等待", "加 回复等待"]);
    expect(result.saved.displayed).toEqual(["8", "4", "121"]);
    expect(result.saved).toMatchObject({ sign_interval: 8, random_seconds: 4, reply_timeout_seconds: 121, enabled: false });
  }, 30_000);

  it("logs out the active profile after stopping runtime and cancelling login", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-logout-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-logout-data-");
    await fs.mkdir(path.join(workdir, "session"), { recursive: true });
    await fs.writeFile(path.join(workdir, "session", "telegram.session"), "fake session");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_AUTH: "1", TS_SIGNER_SMOKE_FAKE_RUNTIME: "1", TS_SIGNER_SMOKE_FAKE_LOGOUT: "1" },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callLogoutFlow(target.webSocketDebuggerUrl);
    expect(result.statusLabelBefore).toMatch(/已登录/);
    expect(result.statusLabelAfter).toMatch(/未登录|未配置/);
    expect(result.hasSessionBefore).toBe(true);
    expect(result.scheduledPhase).toBe("scheduled");
    expect(result.loggedOut).toBe(true);
    expect(result.phaseAfter).toBe("idle");
    expect(result.staleAuthRejected).toBe(true);
    expect(result.hasSessionAfter).toBe(false);
  }, 30_000);

  it("completes login, code retry, and 2FA through the renderer preload bridge", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-auth-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-auth-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_AUTH: "1" },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const events = await callAuthFlow(target.webSocketDebuggerUrl);
    expect(events).toBeDefined();
    expect(events.map((event) => event.type)).toEqual([
      "auth-prompt", "auth-code-sent", "auth-prompt", "auth-invalid", "auth-prompt", "auth-prompt", "auth-finished",
    ]);
    expect(events.at(-1)).toMatchObject({ type: "auth-finished", user: { id: 42, firstName: "Smoke User" } });
  }, 30_000);

  it("keeps the login prompt input and submit buttons on one row", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-auth-row-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-auth-row-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_AUTH: "1", TG_API_ID: "6111111", TG_API_HASH: "c".repeat(32) },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callAuthPromptLayout(target.webSocketDebuggerUrl);
    expect(result.hasPrompt).toBe(true);
    expect(result.sameRow).toBe(true);
  }, 30_000);

  it("shows app-level credentials and logs in without re-entering them", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-credentials-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-credentials-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_AUTH: "1", TG_API_ID: "6111111", TG_API_HASH: "b".repeat(32) },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callCredentialsFlow(target.webSocketDebuggerUrl);
    expect(result.maskedId).toBe("6111111");
    expect(result.maskedHash).toBe(`${"b".repeat(8)}…${"b".repeat(4)}`);
    expect(result.source).toBe("env");
    expect(result.visibleInUi).toBe(true);
    expect(result.authStartedWithoutInput).toBe(true);
  }, 30_000);

  it("pages, searches, and saves versioned config through the renderer preload bridge", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-config-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-config-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_DIALOGS: "1" },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callConfigDialogFlow(target.webSocketDebuggerUrl);
    expect(result.firstCount).toBe(100);
    expect(result.secondFirst).toBe("测试群组 101");
    expect(result.searchResult).toEqual(["测试群组 499"]);
    expect(result.staleRejected).toBe(true);
    expect(result.savedChatName).toBe("测试群组 001");
    expect(result.savedReplyTimeout).toBe(90);
  }, 30_000);

  it("preserves a custom schedule until the user picks and saves a daily time", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-schedule-time-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-schedule-time-data-");
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "15 6 * * MON",
      timezone: "UTC",
      chats: [],
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await callRendererBridge(target.webSocketDebuggerUrl);
    const result = await callScheduleTimeFlow(target.webSocketDebuggerUrl);

    expect(result.preservedSchedule).toBe("15 6 * * MON");
    expect(result.newSchedule).toBe("59 0 * * *");
    expect(result.displayedTime).toBe("00:59");
  }, 30_000);

  it("filters configured chats and applies bulk actions in the renderer", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-chat-filter-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-chat-filter-data-");
    const at = new Date("2026-12-18T01:00:00.000Z");
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const runId = store.beginRun(at, "manual");
        store.recordChat(runId, { chatId: "-1001", chatName: "failed group", position: 0, success: false, actions: [], replies: [] }, at, at);
        store.recordChat(runId, { chatId: "-1002", chatName: "ok group", position: 1, success: true, actions: [], replies: [] }, at, at);
        store.finishRun(runId, { skipped: false, success: false, chats: [] }, at);
      } finally { store.close(); }
    });
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: [
        { chat_id: "-1001", name: "failed group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        { chat_id: "-1002", name: "ok group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        { chat_id: "-1003", name: "disabled group", enabled: false, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
      ],
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(600);
    const result = await callChatFilterFlow(target.webSocketDebuggerUrl);
    expect(result.allCount).toBe(3);
    expect(result.failedCount).toBe(1);
    expect(result.disabledCount).toBe(1);
    expect(result.unconfirmedCount).toBe(2);
    expect(result.bulkDisabled).toBe(true);
    expect(result.bulkActionApplied).toBe("批量签到");
    expect(result.sentBadge).toBe("已发送 · 未验证结果");
  }, 30_000);

  it("reruns only the latest failed chats and leaves the checkpoint unchanged", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-rerun-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-rerun-data-");
    const at = new Date("2026-12-20T01:00:00.000Z");
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const older = store.beginRun(new Date("2026-12-19T01:00:00.000Z"), "scheduled");
        store.recordChat(older, { chatId: "-1001", chatName: "older failed group", position: 0, success: false, actions: [], replies: [] }, new Date("2026-12-19T01:00:00.000Z"), new Date("2026-12-19T01:00:00.000Z"));
        store.finishRun(older, { skipped: false, success: false, chats: [] }, new Date("2026-12-19T01:00:00.000Z"));
        const latest = store.beginRun(at, "scheduled");
        store.recordChat(latest, { chatId: "-1002", chatName: "latest failed group", position: 0, success: false, actions: [], replies: [] }, at, at);
        store.recordChat(latest, { chatId: "-1003", chatName: "latest ok group", position: 1, success: true, actions: [], replies: [] }, at, at);
        store.finishRun(latest, { skipped: false, success: false, chats: [] }, at);
        store.markSigned(at, "UTC");
      } finally { store.close(); }
    });
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: [
        { chat_id: "-1001", name: "older failed group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        { chat_id: "-1002", name: "latest failed group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        { chat_id: "-1003", name: "latest ok group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
      ],
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_AUTH: "1", TS_SIGNER_SMOKE_FAKE_RUNTIME: "1" },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(600);
    const result = await callRerunFlow(target.webSocketDebuggerUrl);
    expect(result.failedChatIds).toEqual(["-1002"]);
    expect(result.rerunAllLabel).toContain("1");
    expect(result.singleRunId).toBeGreaterThan(2);
    expect(result.allRunId).toBeGreaterThan(result.singleRunId);
    expect(result.historyCount).toBe(4);
    terminateProcessTree(child, "SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const store = new SqliteSignRecordStore(workdir);
    try {
      expect(store.load().last_signed_at).toBe(at.toISOString());
      expect(store.listRuns(2).map((run) => run.chats.map((chat) => chat.chatId))).toEqual([
        ["-1002"],
        ["-1002"],
      ]);
    } finally { store.close(); }
  }, 30_000);

  it("removes a chat from the detail drawer instead of the list row", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-chat-remove-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-chat-remove-data-");
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: [
        { chat_id: "-2001", name: "keep group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
        { chat_id: "-2002", name: "remove group", enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] },
      ],
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(600);
    const result = await callChatRemovalFlow(target.webSocketDebuggerUrl);
    expect(result.listHasRemoveButton).toBe(false);
    expect(result.drawerHasDeleteButton).toBe(true);
    expect(result.chatNamesAfterDelete).toEqual(["keep group"]);
  }, 30_000);

  it("virtualizes a 500-chat configuration and moves the rendered window on scroll", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-virtual-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-virtual-data-");
    await fs.writeFile(path.join(workdir, "config.json"), JSON.stringify({
      version: 2,
      sign_at: "0 8 * * *",
      random_seconds: 0,
      sign_interval: 1,
      timezone: "UTC",
      chats: Array.from({ length: 500 }, (_, index) => ({ chat_id: -100000 - index, name: `虚拟群组 ${String(index + 1).padStart(3, "0")}`, enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] })),
    }));
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(600);
    const result = await callVirtualListFlow(target.webSocketDebuggerUrl);
    expect(result.renderedAtTop).toBeLessThan(40);
    expect(result.firstAtTop).toBe("虚拟群组 001");
    expect(result.renderedAfterScroll).toBeLessThan(40);
    expect(result.firstAfterScroll).not.toBe("虚拟群组 001");
  }, 30_000);

  it("controls scheduling and runs, then restores sequenced runtime events through preload", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-runtime-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-runtime-data-");
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir, TS_SIGNER_SMOKE_FAKE_RUNTIME: "1" },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callRuntimeControlFlow(target.webSocketDebuggerUrl);
    expect(result.initialPhase).toBe("idle");
    expect(result.startedPhase).toBe("scheduled");
    expect(result.runId).toBe(42);
    expect(result.wrongRunCancelled).toBe(false);
    expect(result.runCancelled).toBe(true);
    expect(result.latestEventSequence).toBeGreaterThan(0);
    expect(result.recoveredEvents).toBeGreaterThan(0);
    expect(result.recoveredTypes).toContain("run-started");
    expect(result.logText).toContain("开始运行");
  }, 30_000);

  it("queries history and daily action stats, then clears history and resets checkpoint independently", async () => {
    const userDataPath = await makeTemporaryDirectory("ts-signer-electron-history-");
    const workdir = await makeTemporaryDirectory("ts-signer-electron-history-data-");
    const at = new Date("2026-12-18T01:00:00.000Z");
    await withWorkdirLock(workdir, () => {
      const store = new SqliteSignRecordStore(workdir);
      try {
        const chat = {
          chatId: "-100800", chatName: "history fixture", position: 0, success: true,
          actions: [{ action: { type: "send_text" as const, text: "签到" }, success: true }],
          replies: [{ sentMessageId: 10, messageId: 11, receivedAt: at, senderId: 12, senderName: "bot", senderType: "bot" as const, replyToMessageId: 10, relation: "direct_reply" as const, text: "签到成功" }],
        };
        const runId = store.beginRun(at, "manual");
        store.recordChat(runId, chat, at, at);
        store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, at);
        const replyChat = { ...chat, replies: [{ sentMessageId: 10, messageId: 12, receivedAt: at, senderId: 13, senderName: "checkin_bot", senderType: "bot" as const, replyToMessageId: 10, relation: "direct_reply" as const, text: "签到成功，获得 5 积分" }] };
        const replyAt = new Date("2026-12-18T02:00:00.000Z");
        const replyRun = store.beginRun(replyAt, "manual");
        store.recordChat(replyRun, replyChat, replyAt, replyAt);
        store.finishRun(replyRun, { skipped: false, success: true, chats: [replyChat] }, replyAt);
        const otherChat = { ...chat, chatId: "-100801", chatName: "scheduled fixture", success: false, actions: [{ action: { type: "send_text" as const, text: "签到" }, success: false, error: "CHAT_WRITE_FORBIDDEN: not enough rights" }] };
        const otherRun = store.beginRun(new Date("2026-12-17T01:00:00.000Z"), "scheduled");
        store.recordChat(otherRun, otherChat, new Date("2026-12-17T01:00:00.000Z"), new Date("2026-12-17T01:00:00.000Z"));
        store.finishRun(otherRun, { skipped: false, success: false, chats: [otherChat] }, new Date("2026-12-17T01:00:00.000Z"));
        store.markSigned(at);
      } finally { store.close(); }
    });
    const remoteDebuggingPort = await getAvailablePort();
    const child = spawn(electronBinary, ["--no-sandbox", "--disable-gpu", "--remote-allow-origins=*", `--remote-debugging-port=${remoteDebuggingPort}`, `--user-data-dir=${userDataPath}`, packageRoot], {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: { ...process.env, TS_SIGNER_SMOKE_TEST: "1", TS_SIGNER_SMOKE_USER_DATA: userDataPath, TS_SIGNER_WORKDIR: workdir },
    });
    runningChildren.push(child);
    const target = await waitForRendererTarget(child, remoteDebuggingPort, () => "");
    await delay(500);
    const result = await callHistoryFlow(target.webSocketDebuggerUrl);
    expect(result.total).toBe(3);
    expect(result.filteredTotal).toBe(2);
    expect(result.invalidFilterRejected).toBe(true);
    expect(result.chatName).toBe("history fixture");
    expect(result.replyText).toBe("签到成功，获得 5 积分");
    expect(result.successfulActions).toBe(2);
    expect(result.detailRendered).toBe(true);
    expect(result.chatErrorVisible).toBe(true);
    expect(result.chartSeriesCount).toBe(2);
    expect(result.chartHasPoints).toBe(true);
    expect(result.chart30DaysHasPoints).toBe(true);
    expect(result.afterClear).toBe(0);
    expect(result.statsAfterClear).toBe(0);
    expect(result.chatStatus).toMatchObject({ chatId: '-100800', executedToday: false });
    expect(result.latestReplyVisible).toBe(true);
    expect(result.filteredRows).toBe(2);
  }, 30_000);

  it("starts the electron-vite development server with a live preload bridge", async () => {
    const appInfo = await launchDevelopmentSmoke();

    expect(appInfo.appName).toBe("ts-signer");
    expect(appInfo.coreVersion).toBe("0.1.0");
    expect(appInfo.exposesNodeGlobals).toBe(false);
    expect(appInfo.hasAppIcon).toBe(true);
  }, 30_000);

  it.skipIf(process.platform !== "darwin" || !existsSync(packagedAppExecutable))(
    "opens the packaged app, loads native sqlite, and switches to the dark icon",
    async () => {
      const appInfo = await launchDesktopSmoke(packagedAppExecutable, undefined, true);

      expect(appInfo.appName).toBe("ts-signer");
      expect(appInfo.coreVersion).toBe("0.1.0");
      expect(appInfo.electronVersion).toMatch(/^45\.6\.1$/);
      expect(appInfo.exposesNodeGlobals).toBe(false);
      expect(appInfo.hasAppIcon).toBe(true);
      expect(appInfo.appIconFile).toBe("/app-icon-dark.png");
    },
    30_000,
  );

  it("opens history and an MTCute session with the same native sqlite driver in Electron", async () => {
    const workdir = await makeTemporaryDirectory("ts-signer-electron-storage-");
    const script = `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import path from "node:path";
      import { pathToFileURL } from "node:url";

      const core = await import(pathToFileURL(process.env.TS_SIGNER_CORE_ENTRY).href);
      const workdir = process.env.TS_SIGNER_TEST_WORKDIR;
      const at = new Date("2026-12-17T00:00:00.000Z");
      fs.cpSync(process.env.TS_SIGNER_V1_FIXTURE, workdir, { recursive: true });
      const config = core.loadConfig(workdir);
      assert.equal(config.sign_at, "0 8 * * *");
      assert.equal(config.chats[0].chat_id, -1001234567890);
      const store = new core.SqliteSignRecordStore(workdir);
      assert.deepEqual(store.load(), {
        last_signed_date: "2026-12-16",
        last_signed_at: "2026-12-16T23:00:00.000Z",
      });
      const chat = {
        chatId: "-1001234567890",
        chatName: "Electron smoke fixture",
        position: 0,
        success: true,
        actions: [],
        replies: [],
      };
      const runId = store.beginRun(at, "manual");
      store.recordChat(runId, chat, at, at);
      store.finishRun(runId, { skipped: false, success: true, chats: [chat] }, at);
      const [run] = store.listRuns(1);
      assert.equal(run.executionStatus, "success");
      assert.equal(run.chats[0].chatId, chat.chatId);
      assert.equal(store.load().last_signed_at, at.toISOString());
      store.close();

      const reopenedStore = new core.SqliteSignRecordStore(workdir);
      assert.equal(reopenedStore.listRuns(1)[0].chats[0].chatName, chat.chatName);
      reopenedStore.close();

      const client = core.createTelegramClient(workdir);
      await client.prepare();
      await client.destroy();
      assert.ok(fs.existsSync(path.join(workdir, "session", "telegram.session")));
      console.log("PHASE0_CORE_SMOKE_OK");
    `;
    const result = spawnSync(electronBinary, ["-e", script], {
      encoding: "utf8",
      timeout: 20_000,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        TS_SIGNER_CORE_ENTRY: coreEntry,
        TS_SIGNER_V1_FIXTURE: versionOneFixture,
        TS_SIGNER_TEST_WORKDIR: workdir,
        TG_API_ID: "1",
        TG_API_HASH: "0".repeat(32),
      },
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("PHASE0_CORE_SMOKE_OK");
  }, 25_000);
});

async function launchDesktopSmoke(
  executable: string,
  appPath?: string,
  selectDarkIcon = false,
): Promise<Awaited<ReturnType<typeof callRendererBridge>>> {
  const userDataPath = await makeTemporaryDirectory("ts-signer-electron-ui-");
  const remoteDebuggingPort = await getAvailablePort();
  const args = [
    "--no-sandbox",
    "--disable-gpu",
    "--remote-allow-origins=*",
    `--remote-debugging-port=${remoteDebuggingPort}`,
    `--user-data-dir=${userDataPath}`,
    ...(appPath ? [appPath] : []),
  ];
  const child = spawn(executable, args, {
    cwd: packageRoot,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      TS_SIGNER_SMOKE_TEST: "1",
      TS_SIGNER_SMOKE_USER_DATA: userDataPath,
    },
  });
  runningChildren.push(child);

  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  const target = await waitForRendererTarget(
    child,
    remoteDebuggingPort,
    () => output.join(""),
  );
  try {
    return await callRendererBridge(target.webSocketDebuggerUrl, selectDarkIcon);
  } catch (error) {
    throw new Error(`${String(error)}\n${output.join("")}`);
  }
}

async function launchDevelopmentSmoke(): Promise<
  Awaited<ReturnType<typeof callRendererBridge>>
> {
  const userDataPath = await makeTemporaryDirectory("ts-signer-electron-dev-");
  const remoteDebuggingPort = await getAvailablePort();
  const child = spawn(
    process.execPath,
    [electronViteCli, "dev", "--remoteDebuggingPort", String(remoteDebuggingPort)],
    {
      cwd: packageRoot,
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        TS_SIGNER_SMOKE_TEST: "1",
        TS_SIGNER_SMOKE_USER_DATA: userDataPath,
      },
    },
  );
  runningChildren.push(child);

  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  const target = await waitForRendererTarget(
    child,
    remoteDebuggingPort,
    () => output.join(""),
  );
  try {
    return await callRendererBridge(target.webSocketDebuggerUrl);
  } catch (error) {
    throw new Error(`${String(error)}\n${output.join("")}`);
  }
}

function terminateProcessTree(
  child: ChildProcess,
  signal: NodeJS.Signals,
): void {
  if (child.pid && process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
    } catch {}
    return;
  }
  child.kill(signal);
}

async function makeTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

async function getAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

async function waitForRendererTarget(
  child: ChildProcess,
  port: number,
  getOutput: () => string,
): Promise<{ webSocketDebuggerUrl: string }> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Electron exited before creating a window. ${getOutput()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const targets = (await response.json()) as Array<{
          type: string;
          url: string;
          webSocketDebuggerUrl: string;
        }>;
        const page = targets.find(
          (target) =>
            target.type === "page" &&
            (target.url.startsWith("ts-signer://app/") ||
              target.url.startsWith("http://localhost:")),
        );
        if (page) return page;
      }
    } catch {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for an Electron renderer. ${getOutput()}`);
}

async function callRendererBridge(
  webSocketUrl: string,
  selectDarkIcon = false,
): Promise<{
  appName: string;
  version: string;
  electronVersion: string;
  coreVersion: string;
  exposesNodeGlobals: boolean;
  hasAppIcon: boolean;
  appIconFile: string | undefined;
  workspace?: {
    baseWorkdir: string;
    activeProfile: string;
    activeWorkdir: string;
    profiles: Array<{ name: string; isDefault: boolean }>;
  };
}> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error("Could not connect to the Electron renderer")),
      { once: true },
    );
  });

  try {
    let requestId = 0;
    const sendCommand = (
      method: string,
      params: Record<string, unknown>,
    ): Promise<{
      result?: {
        result?: {
          value?: unknown;
        };
      };
    }> =>
      new Promise((resolve, reject) => {
        const id = ++requestId;
        const timeout = setTimeout(
          () => reject(new Error(`Renderer did not answer ${method}`)),
          5_000,
        );
        const listener = (event: MessageEvent) => {
          const response = JSON.parse(String(event.data)) as {
            id?: number;
            error?: { message: string };
          };
          if (response.id !== id) return;
          clearTimeout(timeout);
          socket.removeEventListener("message", listener);
          if (response.error) {
            reject(new Error(response.error.message));
            return;
          }
          resolve(response);
        };
        socket.addEventListener("message", listener);
        socket.send(JSON.stringify({ id, method, params }));
      });

    const deadline = Date.now() + 5_000;
    let pageState: {
      url: string;
      readyState: string;
      hasApi: boolean;
      title: string;
    } | undefined;
    while (Date.now() < deadline) {
      const response = await sendCommand("Runtime.evaluate", {
        expression: `({
          url: location.href,
          readyState: document.readyState,
          title: document.title,
          hasApi: typeof window.tsSigner?.getAppInfo === "function"
        })`,
        returnByValue: true,
      });
      pageState = response.result?.result?.value as typeof pageState;
      const trustedAppPage =
        pageState?.url.startsWith("ts-signer://app/") ||
        pageState?.url.startsWith("http://localhost:");
      if (trustedAppPage && pageState?.readyState === "complete" && pageState.hasApi) {
        break;
      }
      await delay(50);
    }
    const trustedAppPage =
      pageState?.url.startsWith("ts-signer://app/") ||
      pageState?.url.startsWith("http://localhost:");
    assert.ok(
      trustedAppPage &&
        pageState.readyState === "complete" &&
        pageState.hasApi,
      `Renderer did not load the app page with its preload API: ${JSON.stringify(pageState)}`,
    );

    const response = await sendCommand("Runtime.evaluate", {
      expression: `window.tsSigner.getAppInfo().then(async appInfo => {
        if (${selectDarkIcon}) {
          document.querySelector("button.workspace").click();
          const waitFor = async (find) => {
            for (let attempt = 0; attempt < 100; attempt++) {
              const result = find();
              if (result) return result;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw new Error("The dark app icon did not load");
          };
          const option = await waitFor(() => [...document.querySelectorAll(".app-icon-option")]
            .find(button => !button.disabled && button.textContent.trim() === "深色版"));
          option.click();
          await waitFor(() => option.getAttribute("aria-pressed") === "true" &&
            document.querySelector('link[rel="icon"]').href === option.querySelector("img").src);
        }
        const icon = document.querySelector("img.ws-logo");
        const favicon = document.querySelector('link[rel="icon"]');
        const hasAppIcon = Boolean(icon && favicon?.href === icon.src &&
          await icon.decode().then(() => icon.naturalWidth > 0, () => false));
        return {
          ...appInfo,
          hasAppIcon,
          appIconFile: icon ? new URL(icon.src).pathname : undefined,
          exposesNodeGlobals: typeof window.require !== 'undefined' || typeof window.process !== 'undefined' || typeof window.ipcRenderer !== 'undefined',
        };
      })`,
      awaitPromise: true,
      returnByValue: true,
    });
    const appInfo = response.result?.result?.value as {
      appName: string;
      version: string;
      electronVersion: string;
      coreVersion: string;
      exposesNodeGlobals: boolean;
      hasAppIcon: boolean;
      appIconFile: string | undefined;
    };
    const workspaceResponse = await sendCommand("Runtime.evaluate", {
      expression:
        "Promise.all([window.tsSigner.getSettings(), window.tsSigner.listProfiles()]).then(([settings, profiles]) => ({ baseWorkdir: settings.baseWorkdir, activeProfile: settings.activeProfile, activeWorkdir: settings.activeWorkdir, profiles }))",
      awaitPromise: true,
      returnByValue: true,
    });
    return {
      ...appInfo,
      workspace: workspaceResponse.result?.result?.value as {
        baseWorkdir: string;
        activeProfile: string;
        activeWorkdir: string;
        profiles: Array<{ name: string; isDefault: boolean }>;
      },
    };
  } finally {
    socket.close();
  }
}

async function callProfileCreation(
  webSocketUrl: string,
  name: string,
): Promise<{ activeProfile: string; profiles: Array<{ name: string }> }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const response = await new Promise<{ result?: { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } } }>((resolve, reject) => {
      const id = 1;
      const timeout = setTimeout(() => reject(new Error("Profile creation timed out")), 5_000);
      socket.addEventListener("message", function onMessage(event) {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } }; error?: { message: string } };
        if (message.id !== id) return;
        clearTimeout(timeout);
        socket.removeEventListener("message", onMessage);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message);
      });
      socket.send(JSON.stringify({
        id,
        method: "Runtime.evaluate",
        params: {
          expression: `new Promise((resolve, reject) => { const run = () => typeof window.tsSigner?.createProfile === 'function' ? window.tsSigner.createProfile(${JSON.stringify(name)}).then(resolve, reject) : setTimeout(run, 25); run(); })`,
          awaitPromise: true,
          returnByValue: true,
        },
      }));
    });
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text);
    return response.result?.result?.value as { activeProfile: string; profiles: Array<{ name: string }> };
  } finally {
    socket.close();
  }
}

async function callControlMigrationFlow(webSocketUrl: string): Promise<{
  profileRole: string;
  profileSlot: string;
  activeProfile: string;
  switchSlot: string;
  switchBefore: string;
  switchAfter: string;
  inputSlots: string[];
  stepperSlots: string[];
  stepperButtons: string[];
  saved: { displayed: string[]; sign_interval: number; random_seconds: number; reply_timeout_seconds: number; enabled: boolean };
}> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `(async () => {
      async function waitFor(find, description = "the expected state") {
        for (let attempt = 0; attempt < 160; attempt++) {
          const result = await find();
          if (result) return result;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error("Controls did not reach " + description);
      }
      const press = (element, key) => {
        element.focus();
        element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      };
      const trigger = await waitFor(() => document.querySelector('button[aria-label="当前档案"]'));
      const profileRole = trigger.getAttribute('role') ?? '';
      const profileSlot = trigger.getAttribute('data-slot') ?? '';
      press(trigger, 'Enter');
      const personal = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
        .find(option => option.textContent.trim() === 'personal'));
      press(personal, 'Enter');
      const activeProfile = await waitFor(async () => {
        const settings = await window.tsSigner.getSettings();
        return settings.activeProfile === 'personal' ? settings.activeProfile : undefined;
      });
      (await waitFor(() => [...document.querySelectorAll('.nav-item')].find(button => button.textContent.includes('群组')))).click();
      const switchEl = await waitFor(() => document.querySelector('.chat-row [data-slot="switch"]'));
      const switchSlot = switchEl.getAttribute('data-slot') ?? '';
      const switchBefore = switchEl.getAttribute('aria-checked') ?? '';
      switchEl.click();
      const switchAfter = await waitFor(() => {
        const value = document.querySelector('.chat-row [data-slot="switch"]')?.getAttribute('aria-checked');
        return value === 'false' ? value : undefined;
      });
      (await waitFor(() => [...document.querySelectorAll('.nav-item')].find(button => button.textContent.includes('设置')))).click();
      (await waitFor(() => [...document.querySelectorAll('.settings-nav button')].find(button => button.textContent === '调度'))).click();
      const numberInputs = await waitFor(() => {
        const inputs = [...document.querySelectorAll('.config-fields input[type="number"]')];
        return inputs.length === 3 ? inputs : undefined;
      }, 'three number inputs');
      const inputSlots = numberInputs.map(input => input.getAttribute('data-slot') ?? '');
      const steppers = numberInputs.map(input => input.closest('[data-slot="input-group"]'));
      const stepperSlots = steppers.map(stepper => stepper?.getAttribute('data-slot') ?? '');
      const stepperButtons = steppers.flatMap(stepper => [...(stepper?.querySelectorAll('button') ?? [])]
        .map(button => button.getAttribute('aria-label') ?? ''));
      const setValue = (input, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setValue(numberInputs[0], '7');
      await new Promise(resolve => setTimeout(resolve, 30));
      setValue(numberInputs[1], '3');
      await new Promise(resolve => setTimeout(resolve, 30));
      setValue(numberInputs[2], '120');
      await new Promise(resolve => setTimeout(resolve, 30));
      const increment = label => [...document.querySelectorAll('button')]
        .find(button => button.getAttribute('aria-label') === label)?.click();
      increment('加 群间隔');
      await new Promise(resolve => setTimeout(resolve, 30));
      increment('加 随机延迟');
      await new Promise(resolve => setTimeout(resolve, 30));
      increment('加 回复等待');
      await new Promise(resolve => setTimeout(resolve, 30));
      const displayed = numberInputs.map(input => input.value);
      (await waitFor(() => [...document.querySelectorAll('.page[data-page="settings"] button')].find(button => button.textContent === '保存配置'))).click();
      await new Promise(resolve => setTimeout(resolve, 500));
      const savedConfig = (await window.tsSigner.getConfig()).config;
      const saved = { displayed, sign_interval: savedConfig.sign_interval, random_seconds: savedConfig.random_seconds, reply_timeout_seconds: savedConfig.reply_timeout_seconds, enabled: savedConfig.chats[0].enabled !== false };
      return { profileRole, profileSlot, activeProfile, switchSlot, switchBefore, switchAfter, inputSlots, stepperSlots, stepperButtons, saved };
    })()`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Control migration flow timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as {
          id?: number;
          error?: { message: string };
          result?: { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } };
        };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.error) reject(new Error(response.error.message));
        else if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{
      profileRole: string;
      profileSlot: string;
      activeProfile: string;
      switchSlot: string;
      switchBefore: string;
      switchAfter: string;
      inputSlots: string[];
      stepperSlots: string[];
      stepperButtons: string[];
      saved: { displayed: string[]; sign_interval: number; random_seconds: number; reply_timeout_seconds: number; enabled: boolean };
    }>;
  } finally {
    socket.close();
  }
}

async function callAuthFlow(webSocketUrl: string): Promise<Array<{ type: string; user?: { id: string; firstName: string } }>> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Login flow timed out")), 10_000);
      const expression = `new Promise((resolve, reject) => {
        const boot = () => {
        if (typeof window.tsSigner?.onAuthEvent !== 'function') { setTimeout(boot, 25); return; }
        const events = [];
        let codeCount = 0;
        const unsubscribe = window.tsSigner.onAuthEvent(event => {
          events.push(event);
          if (event.type === 'auth-prompt') {
            const value = event.kind === 'phone' ? '+15550000000' : event.kind === 'code' ? (++codeCount === 1 ? 'bad' : '12345') : 'password';
            window.tsSigner.submitAuth({ authId: event.authId, requestId: event.requestId, value }).catch(reject);
          } else if (event.type === 'auth-failed') reject(new Error(event.message));
          else if (event.type === 'auth-finished') { unsubscribe(); resolve(events); }
        });
        window.tsSigner.startAuth({ apiId: 1, apiHash: '${"a".repeat(32)}' }).catch(reject);
        };
        boot();
      })`;
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value as Array<{ type: string; user?: { id: string; firstName: string } }>);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  } finally {
    socket.close();
  }
}

async function callLogoutFlow(webSocketUrl: string): Promise<{ statusLabelBefore: string; statusLabelAfter: string; hasSessionBefore: boolean; scheduledPhase: string; loggedOut: boolean; phaseAfter: string; staleAuthRejected: boolean; hasSessionAfter: boolean }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
      const waitFor = async predicate => { for (let tries = 0; tries < 100; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
      const hasSession = async () => (await window.tsSigner.listProfiles()).find(profile => profile.isDefault)?.hasSession ?? false;
      const statusLabel = async (expected) => { for (let tries = 0; tries < 120; tries++) { const value = document.querySelector('[data-testid="profile-status"]')?.textContent?.trim(); if (value && (!expected || value === expected)) return value; await new Promise(done => setTimeout(done, 25)); } return document.querySelector('[data-testid="profile-status"]')?.textContent?.trim() ?? ''; };
      const statusLabelBefore = await statusLabel("已登录");
      const hasSessionBefore = await hasSession();
      const scheduled = await window.tsSigner.startScheduler();
      let promptRequestId = 0;
      const unsubscribe = window.tsSigner.onAuthEvent(event => { if (event.type === 'auth-prompt') promptRequestId = event.requestId; });
      const started = await window.tsSigner.startAuth({ apiId: 1, apiHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
      await waitFor(() => promptRequestId > 0);
      const originalConfirm = window.confirm;
      window.confirm = () => true;
      document.querySelector('.logout-button')?.click();
      const loggedOut = await waitFor(async () => !(await hasSession()));
      window.confirm = originalConfirm;
      let staleAuthRejected = false;
      try { await window.tsSigner.submitAuth({ authId: started.authId, requestId: promptRequestId, value: '+15550000000' }); } catch { staleAuthRejected = true; }
      unsubscribe();
      const phaseAfter = (await window.tsSigner.getRuntimeStatus()).status.phase;
      const hasSessionAfter = await hasSession();
      const statusLabelAfter = await statusLabel();
      resolve({ statusLabelBefore, statusLabelAfter, hasSessionBefore, scheduledPhase: scheduled.status.phase, loggedOut, phaseAfter, staleAuthRejected, hasSessionAfter });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Logout flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ statusLabelBefore: string; statusLabelAfter: string; hasSessionBefore: boolean; scheduledPhase: string; loggedOut: boolean; phaseAfter: string; staleAuthRejected: boolean; hasSessionAfter: boolean }>;
  } finally {
    socket.close();
  }
}

async function callAuthPromptLayout(webSocketUrl: string): Promise<{ hasPrompt: boolean; sameRow: boolean }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 200; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        document.querySelector('[data-page-nav="settings"]')?.click();
        await waitFor(() => [...document.querySelectorAll('.settings-nav button')].find(button => button.textContent === '账号'));
        [...document.querySelectorAll('.settings-nav button')].find(button => button.textContent === '账号')?.click();
        await waitFor(() => document.querySelector('.auth-actions button'));
        let authId = '';
        const promptArrived = new Promise(done => {
          const off = window.tsSigner.onAuthEvent(event => {
            if (event.type === 'auth-prompt') { authId = event.authId; off(); done(true); }
          });
        });
        document.querySelector('.auth-actions button')?.click();
        const hasPrompt = await waitFor(() => document.querySelector('.auth-response-form input'));
        await promptArrived;
        if (!hasPrompt) { resolve({ hasPrompt: false, sameRow: false }); return; }
        const input = document.querySelector('.auth-response-form input');
        const submit = [...document.querySelectorAll('.auth-response-form button')].find(button => button.textContent === '提交');
        const inputRect = input.getBoundingClientRect();
        const submitRect = submit.getBoundingClientRect();
        const inputCenter = inputRect.top + inputRect.height / 2;
        const submitCenter = submitRect.top + submitRect.height / 2;
        const sameRow = Math.abs(inputCenter - submitCenter) <= 2 && submitRect.left > inputRect.left;
        if (authId) await window.tsSigner.cancelAuth(authId);
        resolve({ hasPrompt, sameRow });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Auth prompt layout timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ hasPrompt: boolean; sameRow: boolean }>;
  } finally {
    socket.close();
  }
}

async function callCredentialsFlow(webSocketUrl: string): Promise<{ maskedId: string; maskedHash: string; source: string; visibleInUi: boolean; authStartedWithoutInput: boolean }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 160; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        const credentials = await window.tsSigner.getAppCredentials();
        document.querySelector('[data-page-nav="settings"]')?.click();
        await waitFor(() => [...document.querySelectorAll('.settings-nav button')].find(button => button.textContent === '账号'));
        [...document.querySelectorAll('.settings-nav button')].find(button => button.textContent === '账号')?.click();
        const visibleInUi = await waitFor(() => Boolean(document.querySelector('[data-testid="app-credentials"]')));
        let authStartedWithoutInput = false;
        const unsubscribe = window.tsSigner.onAuthEvent(event => {
          if (event.type === 'auth-prompt' && event.kind === 'phone') { authStartedWithoutInput = true; unsubscribe(); void window.tsSigner.cancelAuth(event.authId); }
        });
        await window.tsSigner.startAuth();
        await waitFor(() => authStartedWithoutInput);
        unsubscribe();
        resolve({ maskedId: credentials?.apiId ?? '', maskedHash: credentials?.apiHash ?? '', source: credentials?.source ?? '', visibleInUi, authStartedWithoutInput });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Credentials flow timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ maskedId: string; maskedHash: string; source: string; visibleInUi: boolean; authStartedWithoutInput: boolean }>;
  } finally {
    socket.close();
  }
}

async function callConfigDialogFlow(webSocketUrl: string): Promise<{ firstCount: number; secondFirst: string; searchResult: string[]; staleRejected: boolean; savedChatName: string; savedReplyTimeout: number }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async resolve => {
      const initial = await window.tsSigner.getConfig();
      const first = await window.tsSigner.listDialogs({ limit: 100 });
      const second = await window.tsSigner.listDialogs({ limit: 100, cursor: first.nextCursor });
      const search = await window.tsSigner.listDialogs({ limit: 100, search: '测试群组 499' });
      const config = { ...initial.config, reply_timeout_seconds: 90, chats: [{ chat_id: first.dialogs[0].id, name: first.dialogs[0].name, enabled: true, delete_after: null, action_interval: 1, actions: [{ type: 'send_text', text: 'hello' }] }] };
      const saved = await window.tsSigner.updateConfig({ expectedRevision: initial.revision, config });
      let staleRejected = false;
      try { await window.tsSigner.updateConfig({ expectedRevision: initial.revision, config }); } catch { staleRejected = true; }
      resolve({ firstCount: first.dialogs.length, secondFirst: second.dialogs[0].name, searchResult: search.dialogs.map(dialog => dialog.name), staleRejected, savedChatName: saved.config.chats[0].name, savedReplyTimeout: saved.config.reply_timeout_seconds });
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Config and dialog flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ firstCount: number; secondFirst: string; searchResult: string[]; staleRejected: boolean; savedChatName: string; savedReplyTimeout: number }>;
  } finally {
    socket.close();
  }
}

async function callScheduleTimeFlow(webSocketUrl: string): Promise<{ preservedSchedule: string; newSchedule: string; displayedTime: string }> {
  const socket = new WebSocket(webSocketUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
    });
    const expression = `(async () => {
      async function waitFor(find) {
        for (let attempt = 0; attempt < 100; attempt++) {
          const result = await find();
          if (result) return result;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error("Schedule controls did not reach the expected state");
      }
      const button = (selector, label) => waitFor(() => [...document.querySelectorAll(selector)]
        .find(element => element.textContent.trim() === label && !element.disabled));
      (await button('.nav-item', '设置')).click();
      (await button('.settings-nav button', '调度')).click();
      const convert = await button('.page[data-page="settings"] button', '改为每天定时');
      const timezone = document.querySelector('input[aria-label="时区"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(timezone, 'Asia/Shanghai');
      timezone.dispatchEvent(new Event('input', { bubbles: true }));
      const save = () => button('.page[data-page="settings"] button', '保存配置');
      (await save()).click();
      const preserved = await waitFor(async () => {
        const { config } = await window.tsSigner.getConfig();
        return config.timezone === 'Asia/Shanghai' && config;
      });
      await save();
      convert.click();
      const picker = (label) => waitFor(() => document.querySelector('button[role="combobox"][aria-label="' + label + '"]'));
      const pressEnter = (element) => {
        element.focus();
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      };
      for (const [label, value] of [['签到小时', '00'], ['签到分钟', '59']]) {
        const trigger = await picker(label);
        pressEnter(trigger);
        const option = await waitFor(() => [...document.querySelectorAll('[role="listbox"] [role="option"]')]
          .find(element => element.textContent.trim() === value));
        pressEnter(option);
        await waitFor(() => trigger.getAttribute('aria-expanded') === 'false' && trigger.textContent.trim() === value);
      }
      (await save()).click();
      const saved = await waitFor(async () => {
        const { config } = await window.tsSigner.getConfig();
        return config.sign_at !== preserved.sign_at && config;
      });
      (await button('.settings-nav button', '通用')).click();
      (await button('.settings-nav button', '调度')).click();
      const savedHour = await picker('签到小时');
      const savedMinute = await picker('签到分钟');
      return { preservedSchedule: preserved.sign_at, newSchedule: saved.sign_at, displayedTime: savedHour.textContent.trim() + ':' + savedMinute.textContent.trim() };
    })()`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Schedule picker flow timed out")), 12_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as {
          id?: number;
          error?: { message: string };
          result?: { result?: { value?: { preservedSchedule: string; newSchedule: string; displayedTime: string }; description?: string }; exceptionDetails?: unknown };
        };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        const result = response.result?.result;
        if (!response.result?.exceptionDetails && result?.value) resolve(result.value);
        else reject(new Error(response.error?.message ?? result?.description ?? "Schedule picker flow returned no result"));
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  } finally {
    socket.close();
  }
}

async function callChatFilterFlow(webSocketUrl: string): Promise<{ allCount: number; failedCount: number; disabledCount: number; unconfirmedCount: number; bulkDisabled: boolean; bulkActionApplied: string; sentBadge: string }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 160; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        const nav = page => document.querySelector(\`[data-page-nav="\${page}"]\`)?.click();
        nav('groups');
        const rows = () => document.querySelectorAll('.chat-row').length;
        const save = () => [...document.querySelectorAll('.page[data-page="groups"] button')].find(button => button.textContent === '保存配置')?.click();
        const clickFilter = label => [...document.querySelectorAll('.filters button')].find(button => button.textContent?.startsWith(label))?.click();
        const sendBadge = () => document.querySelector('.chat-row .badge-unverified')?.textContent?.trim() ?? '';
        await waitFor(() => rows() === 3);
        const allCount = rows();
        const sentBadge = sendBadge();
        clickFilter('失败');
        await new Promise(done => setTimeout(done, 50));
        const failedCount = rows();
        clickFilter('已停用');
        await new Promise(done => setTimeout(done, 50));
        const disabledCount = rows();
        clickFilter('未确认');
        await new Promise(done => setTimeout(done, 50));
        const unconfirmedCount = rows();
        clickFilter('全部');
        await new Promise(done => setTimeout(done, 50));
        document.querySelector('.chat-row .checkbox')?.click();
        await new Promise(done => setTimeout(done, 30));
        [...document.querySelectorAll('.bulk-toolbar button')].find(button => button.textContent === '批量停用')?.click();
        await new Promise(done => setTimeout(done, 30));
        save();
        const bulkDisabled = await waitFor(async () => (await window.tsSigner.getConfig()).config.chats.find(chat => String(chat.chat_id) === '-1001')?.enabled === false);
        const input = document.querySelector('input[aria-label="批量动作内容"]');
        if (input) { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, '批量签到'); input.dispatchEvent(new Event('input', { bubbles: true })); }
        await new Promise(done => setTimeout(done, 30));
        [...document.querySelectorAll('.bulk-toolbar button')].find(button => button.textContent === '应用动作')?.click();
        await new Promise(done => setTimeout(done, 30));
        save();
        await waitFor(async () => (await window.tsSigner.getConfig()).config.chats.find(chat => String(chat.chat_id) === '-1001')?.actions[0]?.text === '批量签到');
        const configNow = await window.tsSigner.getConfig();
        const bulkActionApplied = configNow.config.chats.find(chat => String(chat.chat_id) === '-1001')?.actions[0]?.text ?? '';
        resolve({ allCount, failedCount, disabledCount, unconfirmedCount, bulkDisabled, bulkActionApplied, sentBadge });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chat filter flow timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ allCount: number; failedCount: number; disabledCount: number; unconfirmedCount: number; bulkDisabled: boolean; bulkActionApplied: string; sentBadge: string }>;
  } finally {
    socket.close();
  }
}

async function callChatRemovalFlow(webSocketUrl: string): Promise<{ listHasRemoveButton: boolean; drawerHasDeleteButton: boolean; chatNamesAfterDelete: string[] }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 200; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        document.querySelector('[data-page-nav="groups"]')?.click();
        await waitFor(() => document.querySelectorAll('.chat-row').length === 2);
        const listHasRemoveButton = [...document.querySelectorAll('.chat-row button')].some(button => button.textContent?.trim() === '移除');
        const removeRow = [...document.querySelectorAll('.chat-row')].find(row => row.textContent?.includes('remove group'));
        removeRow?.querySelector('.chat-open')?.click();
        await waitFor(() => document.querySelector('.detail-drawer'));
        const deleteButton = [...document.querySelectorAll('.detail-drawer .drawer-foot button')].find(button => button.textContent?.trim() === '删除群组');
        const drawerHasDeleteButton = Boolean(deleteButton);
        window.confirm = () => true;
        deleteButton?.click();
        await waitFor(async () => (await window.tsSigner.getConfig()).config.chats.length === 1);
        await waitFor(() => !document.querySelector('.detail-drawer'));
        const chatNamesAfterDelete = (await window.tsSigner.getConfig()).config.chats.map(chat => chat.name ?? String(chat.chat_id));
        resolve({ listHasRemoveButton, drawerHasDeleteButton, chatNamesAfterDelete });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Chat removal flow timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ listHasRemoveButton: boolean; drawerHasDeleteButton: boolean; chatNamesAfterDelete: string[] }>;
  } finally {
    socket.close();
  }
}

async function callNavigationFlow(webSocketUrl: string): Promise<{ sidebarVisible: boolean; dashboardVisible: boolean; groupsHiddenInitially: boolean; activeNavAfterClick: string; groupsVisibleAfterClick: boolean; dashboardHiddenAfterClick: boolean; switchChecked: string; switchTurnedOff: string }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 160; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        await waitFor(() => document.querySelector('[data-page-nav="groups"]'));
        const sidebarVisible = Boolean(document.querySelector('.sidebar'));
        const dashboard = document.querySelector('.page[data-page="dashboard"]');
        const groups = document.querySelector('.page[data-page="groups"]');
        const dashboardVisible = Boolean(dashboard) && !dashboard.hidden;
        const groupsHiddenInitially = Boolean(groups?.hidden);
        document.querySelector('[data-page-nav="groups"]')?.click();
        await new Promise(done => setTimeout(done, 60));
        const activeNavAfterClick = document.querySelector('.nav-item.active')?.getAttribute('data-page-nav') ?? '';
        const groupsVisibleAfterClick = Boolean(groups) && !groups.hidden;
        const dashboardHiddenAfterClick = Boolean(dashboard?.hidden);
        const switchEl = document.querySelector('.chat-row .switch');
        const switchChecked = switchEl?.getAttribute('aria-checked') ?? '';
        switchEl?.click();
        await new Promise(done => setTimeout(done, 60));
        const switchTurnedOff = document.querySelector('.chat-row .switch')?.getAttribute('aria-checked') ?? '';
        resolve({ sidebarVisible, dashboardVisible, groupsHiddenInitially, activeNavAfterClick, groupsVisibleAfterClick, dashboardHiddenAfterClick, switchChecked, switchTurnedOff });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Navigation flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ sidebarVisible: boolean; dashboardVisible: boolean; groupsHiddenInitially: boolean; activeNavAfterClick: string; groupsVisibleAfterClick: boolean; dashboardHiddenAfterClick: boolean; switchChecked: string; switchTurnedOff: string }>;
  } finally {
    socket.close();
  }
}

async function callRerunFlow(webSocketUrl: string): Promise<{ failedChatIds: string[]; rerunAllLabel: string; singleRunId: number; allRunId: number; historyCount: number }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 160; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        document.querySelector('[data-page-nav="groups"]')?.click();
        await waitFor(() => document.querySelector('.rerun-all'));
        const failedChatIds = await window.tsSigner.getLatestFailedChatIds();
        const rerunAll = document.querySelector('.rerun-all');
        const rerunAllLabel = rerunAll?.textContent ?? '';
        const initialHistory = await window.tsSigner.listHistory({ limit: 10 });
        const rerunChat = [...document.querySelectorAll('.chat-row')].find(row => row.textContent?.includes('latest failed group'))?.querySelector('.rerun-chat');
        rerunChat?.click();
        await waitFor(async () => (await window.tsSigner.listHistory({ limit: 10 })).total === initialHistory.total + 1);
        await waitFor(async () => Boolean((await window.tsSigner.getRuntimeStatus()).status.activeRun));
        const singleRunId = (await window.tsSigner.getRuntimeStatus()).status.activeRun?.runId;
        if (!singleRunId) throw new Error('Single rerun did not become active');
        await window.tsSigner.cancelRun(singleRunId);
        await waitFor(async () => !(await window.tsSigner.getRuntimeStatus()).status.activeRun);
        rerunAll?.click();
        await waitFor(async () => (await window.tsSigner.listHistory({ limit: 10 })).total === initialHistory.total + 2);
        await waitFor(async () => Boolean((await window.tsSigner.getRuntimeStatus()).status.activeRun));
        const allRunId = (await window.tsSigner.getRuntimeStatus()).status.activeRun?.runId;
        if (!allRunId) throw new Error('Bulk rerun did not become active');
        await window.tsSigner.cancelRun(allRunId);
        const history = await window.tsSigner.listHistory({ limit: 10 });
        resolve({ failedChatIds, rerunAllLabel, singleRunId, allRunId, historyCount: history.total });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Rerun flow timed out")), 15_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ failedChatIds: string[]; rerunAllLabel: string; singleRunId: number; allRunId: number; historyCount: number }>;
  } finally {
    socket.close();
  }
}

async function callVirtualListFlow(webSocketUrl: string): Promise<{ renderedAtTop: number; firstAtTop: string; renderedAfterScroll: number; firstAfterScroll: string }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async (resolve, reject) => {
      try {
        const waitFor = async predicate => { for (let tries = 0; tries < 160; tries++) { if (await predicate()) return true; await new Promise(done => setTimeout(done, 25)); } return false; };
        document.querySelector('[data-page-nav="groups"]')?.click();
        const table = () => document.querySelector('.chat-table');
        const rows = () => [...document.querySelectorAll('.chat-row .chat-open strong')];
        await waitFor(() => rows().length > 0 && document.querySelector('.chat-table-inner')?.clientHeight > 0);
        const renderedAtTop = rows().length;
        const firstAtTop = rows()[0]?.textContent ?? '';
        const element = table();
        if (element) element.scrollTop = 5200;
        await new Promise(done => setTimeout(done, 120));
        const renderedAfterScroll = rows().length;
        const firstAfterScroll = rows()[0]?.textContent ?? '';
        resolve({ renderedAtTop, firstAtTop, renderedAfterScroll, firstAfterScroll });
      } catch (error) { reject(error); }
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Virtual list flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ renderedAtTop: number; firstAtTop: string; renderedAfterScroll: number; firstAfterScroll: string }>;
  } finally {
    socket.close();
  }
}

async function callRuntimeControlFlow(webSocketUrl: string): Promise<{ initialPhase: string; startedPhase: string; runId: number; wrongRunCancelled: boolean; runCancelled: boolean; latestEventSequence: number; recoveredEvents: number; recoveredTypes: string[]; logText: string }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async resolve => {
      const initial = await window.tsSigner.getRuntimeStatus();
      const started = await window.tsSigner.startScheduler();
      await window.tsSigner.stopScheduler();
      const run = await window.tsSigner.startRun();
      const wrong = await window.tsSigner.cancelRun(run.runId + 1);
      const cancelled = await window.tsSigner.cancelRun(run.runId);
      const restored = await window.tsSigner.getRuntimeStatus();
      await new Promise(done => setTimeout(done, 150));
      const logText = document.querySelector('.runtime-log')?.textContent ?? '';
      resolve({ initialPhase: initial.status.phase, startedPhase: started.status.phase, runId: run.runId, wrongRunCancelled: wrong.cancelled, runCancelled: cancelled.cancelled, latestEventSequence: restored.latestEventSequence, recoveredEvents: restored.events.length, recoveredTypes: restored.events.map(item => item.event.type), logText });
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Runtime control flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ initialPhase: string; startedPhase: string; runId: number; wrongRunCancelled: boolean; runCancelled: boolean; latestEventSequence: number; recoveredEvents: number; recoveredTypes: string[]; logText: string }>;
  } finally {
    socket.close();
  }
}

async function callHistoryFlow(webSocketUrl: string): Promise<{ total: number; filteredTotal: number; invalidFilterRejected: boolean; chatName: string; replyText: string; successfulActions: number; detailRendered: boolean; chatErrorVisible: boolean; chartSeriesCount: number; chartHasPoints: boolean; chart30DaysHasPoints: boolean; afterClear: number; statsAfterClear: number; chatStatus?: { chatId: string; executedToday: boolean }; latestReplyVisible: boolean; filteredRows: number }> {
  const socket = new WebSocket(webSocketUrl);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Could not connect to renderer")), { once: true });
  });
  try {
    const expression = `new Promise(async resolve => {
      const waitFor = async selector => { for (let tries = 0; tries < 100; tries++) { const element = document.querySelector(selector); if (element) return element; await new Promise(done => setTimeout(done, 25)); } return null; };
      document.querySelector('[data-page-nav="history"]')?.click();
      const summary = await waitFor('.history-run-summary');
      summary?.click();
      await new Promise(done => setTimeout(done, 50));
      const detailRendered = document.body.innerText.includes('签到成功');
      const failedRun = (await window.tsSigner.listHistory({ limit: 10 })).runs.find(run => run.executionStatus === 'failed');
      const failedDetail = failedRun ? await window.tsSigner.getHistoryRun(failedRun.id) : null;
      const chatErrorVisible = Boolean(failedDetail?.chats.some(chat => chat.error && chat.error.includes('CHAT_WRITE_FORBIDDEN')));
      const chart = await waitFor('.page[data-page="charts"] .action-chart svg polyline');
      const chartSeriesCount = document.querySelectorAll('.page[data-page="charts"] .action-chart svg polyline').length;
      const chartHasPoints = Boolean(chart?.getAttribute('points'));
      document.querySelector('[data-page-nav="charts"]')?.click();
      document.querySelector('.stats-filters button:nth-child(2)')?.click();
      await new Promise(done => setTimeout(done, 80));
      const chart30DaysHasPoints = Boolean(document.querySelector('.page[data-page="charts"] .action-chart svg polyline')?.getAttribute('points'));
      document.querySelector('[data-page-nav="history"]')?.click();
      const page = await window.tsSigner.listHistory({ limit: 1, chatId: '-100800' });
      const all = await window.tsSigner.listHistory({ limit: 50 });
      const filtered = await window.tsSigner.listHistory({ limit: 50, chatId: '-100800', trigger: 'manual', status: 'success' });
      let invalidFilterRejected = false;
      try { await window.tsSigner.listHistory({ limit: 50, status: 'unknown' }); } catch { invalidFilterRejected = true; }
      const select = document.querySelector('select[aria-label="历史结果"]');
      if (select) { const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(select, 'success'); select.dispatchEvent(new Event('change', { bubbles: true })); }
      await new Promise(done => setTimeout(done, 120));
      const filteredRows = document.querySelectorAll('.history-run').length;
      const detail = await window.tsSigner.getHistoryRun(page.runs[0].id);
      const stats = await window.tsSigner.getDailyStats({ from: '2026-12-18T00:00:00.000Z', to: '2026-12-19T00:00:00.000Z', timezone: 'UTC' });
      const current = await window.tsSigner.getConfig();
      await window.tsSigner.updateConfig({ expectedRevision: current.revision, config: { ...current.config, chats: [{ chat_id: '-100800', name: 'history fixture', enabled: true, delete_after: null, action_interval: 1, actions: [{ type: 'send_text', text: '签到' }] }] } });
      const statuses = await window.tsSigner.getChatStatuses();
      const chatStatus = statuses.find(status => status.chatId === '-100800');
      const latestReplyVisible = chatStatus?.latestReply?.text.includes('签到成功') ?? false;
      await window.tsSigner.clearHistory();
      const afterClear = await window.tsSigner.listHistory({});
      const statsAfterClear = await window.tsSigner.getDailyStats({ timezone: 'UTC' });
      await window.tsSigner.resetCheckpoint();
      resolve({ total: all.total, filteredTotal: filtered.total, invalidFilterRejected, chatName: detail.chats[0].chatName, replyText: detail.chats[0].replies[0].text, successfulActions: stats[0].successfulActions, detailRendered, chatErrorVisible, chartSeriesCount, chartHasPoints, chart30DaysHasPoints, afterClear: afterClear.total, statsAfterClear: statsAfterClear.length, chatStatus, latestReplyVisible, filteredRows });
    })`;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("History query flow timed out")), 10_000);
      socket.addEventListener("message", function onMessage(event) {
        const response = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: { text?: string } } };
        if (response.id !== 1) return;
        clearTimeout(timer);
        socket.removeEventListener("message", onMessage);
        if (response.result?.exceptionDetails) reject(new Error(response.result.exceptionDetails.text));
        else resolve(response.result?.result?.value);
      });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    }) as Promise<{ total: number; filteredTotal: number; invalidFilterRejected: boolean; chatName: string; replyText: string; successfulActions: number; detailRendered: boolean; chatErrorVisible: boolean; chartSeriesCount: number; chartHasPoints: boolean; chart30DaysHasPoints: boolean; afterClear: number; statsAfterClear: number; chatStatus?: { chatId: string; executedToday: boolean }; latestReplyVisible: boolean; filteredRows: number }>;
  } finally {
    socket.close();
  }
}
