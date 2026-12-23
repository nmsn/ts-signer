import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { DesktopSettings } from "../shared/workspace.js";
import type { AuthEvent, AuthPromptEvent, DailyStatsResult, DialogPageResult, HistoryPageResult, RuntimeSnapshot, SequencedRuntimeEvent } from "../shared/workspace.js";
import type { ChatRunStatus, SignerConfig, DialogSummary } from "@ts-signer/core";

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo>();
  const [settings, setSettings] = useState<DesktopSettings>();
  const [profiles, setProfiles] = useState<AccountProfile[]>([]);
  const activeProfile = profiles.find((profile) => profile.name === (settings?.activeProfile ?? "default"));
  const [error, setError] = useState<string>();
  const [newProfileName, setNewProfileName] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [authId, setAuthId] = useState<string>();
  const [authPrompt, setAuthPrompt] = useState<AuthPromptEvent>();
  const [authStatus, setAuthStatus] = useState<string>();
  const [config, setConfig] = useState<SignerConfig>();
  const [configRevision, setConfigRevision] = useState<string | null>(null);
  const [dialogs, setDialogs] = useState<DialogSummary[]>([]);
  const [dialogCursor, setDialogCursor] = useState<DialogPageResult["nextCursor"]>(null);
  const [dialogSearch, setDialogSearch] = useState("");
  const [dialogsLoaded, setDialogsLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [runtimeSnapshot, setRuntimeSnapshot] = useState<RuntimeSnapshot>();
  const [runtimeEvents, setRuntimeEvents] = useState<SequencedRuntimeEvent[]>([]);
  const [historyPage, setHistoryPage] = useState<HistoryPageResult>();
  const [historyCursor, setHistoryCursor] = useState<HistoryPageResult["nextCursor"]>(null);
  const [historyDetails, setHistoryDetails] = useState<Record<number, NonNullable<Awaited<ReturnType<typeof window.tsSigner.getHistoryRun>>>>>({});
  const [stats, setStats] = useState<DailyStatsResult>([]);
  const [statsDays, setStatsDays] = useState<7 | 30>(7);
  const [statsChatId, setStatsChatId] = useState("");
  const [chatStatuses, setChatStatuses] = useState<Record<string, ChatRunStatus>>({});
  const [latestFailedChatIds, setLatestFailedChatIds] = useState<string[]>([]);
  const [chatFilter, setChatFilter] = useState<"all" | "failed" | "unconfirmed" | "disabled">("all");
  const [selectedChats, setSelectedChats] = useState<Set<string>>(new Set());
  const [detailChatId, setDetailChatId] = useState<string>();
  const [bulkActions, setBulkActions] = useState("");
  const chatTableRef = useRef<HTMLDivElement>(null);
  const [historyFilters, setHistoryFilters] = useState<{ from: string; to: string; trigger: "" | "scheduled" | "manual"; chatId: string; status: "" | "success" | "partial" | "failed" | "running" }>({ from: "", to: "", trigger: "", chatId: "", status: "" });

  useEffect(() => {
    let lastSequence = 0;
    let pendingEvents: SequencedRuntimeEvent[] = [];
    let snapshotLoaded = false;
    const unsubscribeRuntime = window.tsSigner.onRuntimeEvent((event) => {
      if (!snapshotLoaded) {
        pendingEvents.push(event);
        return;
      }
      if (event.sequence <= lastSequence) return;
      lastSequence = event.sequence;
      acceptRuntimeEvent(event);
    });
    const unsubscribeAuth = window.tsSigner.onAuthEvent((event: AuthEvent) => {
      if (event.type === "auth-prompt") {
        setAuthPrompt(event);
        setAuthStatus(undefined);
      } else if (event.type === "auth-invalid") {
        setAuthStatus(`输入无效，请重新输入${event.kind === "password" ? "两步验证密码" : "验证码"}。`);
      } else if (event.type === "auth-finished") {
        setAuthPrompt(undefined);
        setAuthId(undefined);
        setAuthStatus(`登录成功：${event.user.firstName ?? event.user.id}`);
      } else if (event.type === "auth-failed") {
        setAuthPrompt(undefined);
        setAuthId(undefined);
        setAuthStatus(event.message);
      } else if (event.type === "auth-cancelled") {
        setAuthPrompt(undefined);
        setAuthId(undefined);
        setAuthStatus("登录已取消。");
      }
    });
    window.tsSigner
      .getAppInfo()
      .then(setAppInfo)
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      });
    Promise.all([window.tsSigner.getSettings(), window.tsSigner.listProfiles()])
      .then(([nextSettings, nextProfiles]) => {
        setSettings(nextSettings);
        setProfiles(nextProfiles);
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      });
    void reloadConfig();
    void loadHistory();
    void loadChatStatuses();
    void window.tsSigner.getRuntimeStatus().then((snapshot) => {
      setRuntimeSnapshot(snapshot);
      setRuntimeEvents(snapshot.events);
      lastSequence = snapshot.latestEventSequence;
      snapshotLoaded = true;
      for (const event of pendingEvents.filter((item) => item.sequence > lastSequence)) {
        lastSequence = event.sequence;
        acceptRuntimeEvent(event);
      }
      pendingEvents = [];
    }).catch((loadError: unknown) => setError(loadError instanceof Error ? loadError.message : String(loadError)));
    return () => { unsubscribeAuth(); unsubscribeRuntime(); };
  }, []);

  function acceptRuntimeEvent(event: SequencedRuntimeEvent) {
    setRuntimeEvents((current) => [...current, event].slice(-500));
    setRuntimeSnapshot((current) => current ? { ...current, latestEventSequence: event.sequence } : current);
    const runtimeEvent = event.event as { status?: RuntimeSnapshot["status"] } | null;
    if (runtimeEvent?.status) {
      setRuntimeSnapshot((current) => current ? { ...current, status: runtimeEvent.status! } : current);
    }
  }

  async function reloadConfig() {
    try {
      const result = await window.tsSigner.getConfig();
      setConfig(result.config);
      setConfigRevision(result.revision);
      void loadStats();
      void loadChatStatuses();
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function changeProfile(name: string) {
    try {
      const snapshot = await window.tsSigner.selectProfile(name);
      setSettings({
        baseWorkdir: snapshot.baseWorkdir,
        activeProfile: snapshot.activeProfile,
        activeWorkdir: snapshot.activeWorkdir,
      });
      setProfiles(snapshot.profiles);
      await reloadConfig();
      const runtime = await window.tsSigner.getRuntimeStatus();
      setRuntimeSnapshot(runtime);
      setRuntimeEvents(runtime.events);
      setDialogs([]);
      setDialogCursor(null);
      setDialogsLoaded(false);
      setHistoryPage(undefined);
      setHistoryDetails({});
      setHistoryCursor(null);
      setSelectedChats(new Set());
      setDetailChatId(undefined);
      void loadHistory();
      void loadChatStatuses();
      if (authId) void window.tsSigner.cancelAuth(authId);
      setAuthId(undefined);
      setAuthPrompt(undefined);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function createProfile() {
    try {
      const snapshot = await window.tsSigner.createProfile(newProfileName);
      setSettings({
        baseWorkdir: snapshot.baseWorkdir,
        activeProfile: snapshot.activeProfile,
        activeWorkdir: snapshot.activeWorkdir,
      });
      setProfiles(snapshot.profiles);
      await reloadConfig();
      setDialogs([]);
      setDialogCursor(null);
      setDialogsLoaded(false);
      setHistoryPage(undefined);
      setHistoryDetails({});
      setHistoryCursor(null);
      setSelectedChats(new Set());
      setDetailChatId(undefined);
      void loadHistory();
      void loadChatStatuses();
      setNewProfileName("");
      setError(undefined);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function logoutProfile() {
    if (!window.confirm("退出当前档案的 Telegram 登录？群组配置和历史记录会保留。")) return;
    try {
      const result = await window.tsSigner.logoutProfile();
      const [nextSettings, nextProfiles] = await Promise.all([window.tsSigner.getSettings(), window.tsSigner.listProfiles()]);
      setSettings(nextSettings);
      setProfiles(nextProfiles);
      setAuthId(undefined);
      setAuthPrompt(undefined);
      setAuthStatus(result.loggedOut ? "已退出 Telegram 登录。" : "当前档案没有可退出的登录。");
      const runtime = await window.tsSigner.getRuntimeStatus();
      setRuntimeSnapshot(runtime);
      setRuntimeEvents(runtime.events);
      setError(undefined);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function startAuth() {
    try {
      const started = await window.tsSigner.startAuth({ apiId: Number(apiId), apiHash });
      setAuthId(started.authId);
      setAuthStatus("正在连接 Telegram…");
    } catch (loadError) {
      setAuthStatus(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function submitAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authPrompt) return;
    const form = new FormData(event.currentTarget);
    try {
      await window.tsSigner.submitAuth({ authId: authPrompt.authId, requestId: authPrompt.requestId, value: String(form.get("auth-response") ?? "") });
      event.currentTarget.reset();
      setAuthPrompt(undefined);
    } catch (submitError) {
      setAuthStatus(submitError instanceof Error ? submitError.message : String(submitError));
    }
  }

  async function loadDialogs(search = dialogSearch, cursor?: DialogPageResult["nextCursor"]) {
    setBusy(true);
    try {
      const page = await window.tsSigner.listDialogs({ limit: 100, search, ...(cursor ? { cursor } : {}) });
      setDialogs((current) => cursor ? [...current, ...page.dialogs] : page.dialogs);
      setDialogCursor(page.nextCursor);
      setDialogsLoaded(true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setBusy(false);
    }
  }

  function toggleDialog(dialog: DialogSummary, checked: boolean) {
    if (!config) return;
    const selected = new Set(config.chats.map((chat) => String(chat.chat_id)));
    if (checked) selected.add(String(dialog.id));
    else selected.delete(String(dialog.id));
    const existingById = new Map(config.chats.map((chat) => [String(chat.chat_id), chat]));
    const nextChats = config.chats.filter((chat) => selected.has(String(chat.chat_id)));
    for (const candidate of dialogs) {
      const key = String(candidate.id);
      if (selected.has(key) && !existingById.has(key)) {
        nextChats.push({ chat_id: candidate.id, name: candidate.name, enabled: true, delete_after: null, action_interval: 1, actions: [{ type: "send_text", text: "签到" }] });
      }
    }
    setConfig({ ...config, chats: nextChats });
  }

  async function saveConfig() {
    if (!config) return;
    setBusy(true);
    try {
      const saved = await window.tsSigner.updateConfig({ expectedRevision: configRevision, config });
      setConfig(saved.config);
      setConfigRevision(saved.revision);
      setError(undefined);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setBusy(false);
    }
  }

  async function loadChatStatuses() {
    try {
      const [statuses, failedChatIds] = await Promise.all([
        window.tsSigner.getChatStatuses(),
        window.tsSigner.getLatestFailedChatIds(),
      ]);
      setChatStatuses(Object.fromEntries(statuses.map((status) => [status.chatId, status])));
      setLatestFailedChatIds(failedChatIds);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function rerunChats(chatIds: string[]) {
    if (chatIds.length === 0 || runtimeSnapshot?.status.activeRun) return;
    try {
      const started = await window.tsSigner.rerunChats(chatIds);
      if (started.runId) setAuthStatus(`重跑已启动：#${started.runId}（${chatIds.length} 个群）`);
      setError(undefined);
    } catch (rerunError) {
      setError(rerunError instanceof Error ? rerunError.message : String(rerunError));
    }
  }

  function filteredChats(): Array<{ chat: SignerConfig["chats"][number]; index: number; status?: ChatRunStatus }> {
    if (!config) return [];
    return config.chats
      .map((chat, index) => ({ chat, index, status: chatStatuses[String(chat.chat_id)] }))
      .filter(({ chat, status }) => {
        if (chatFilter === "disabled") return chat.enabled === false;
        if (chatFilter === "failed") return status?.actionStatus === "failed";
        if (chatFilter === "unconfirmed") return status?.confirmationStatus === "unverified";
        return true;
      });
  }

  function toggleChatSelection(chatId: string, checked: boolean) {
    setSelectedChats((current) => {
      const next = new Set(current);
      if (checked) next.add(chatId);
      else next.delete(chatId);
      return next;
    });
  }

  function applyBulkEnabled(enabled: boolean) {
    if (!config || selectedChats.size === 0) return;
    setConfig({ ...config, chats: config.chats.map((chat) => selectedChats.has(String(chat.chat_id)) ? { ...chat, enabled } : chat) });
  }

  function applyBulkActions() {
    if (!config || selectedChats.size === 0) return;
    const text = bulkActions.trim();
    if (!text) return;
    setConfig({ ...config, chats: config.chats.map((chat) => selectedChats.has(String(chat.chat_id)) ? { ...chat, actions: [{ type: "send_text", text }] } : chat) });
  }

  const visibleChats = filteredChats();
  const chatVirtualizer = useVirtualizer({
    count: visibleChats.length,
    getScrollElement: () => chatTableRef.current,
    estimateSize: () => 52,
    overscan: 8,
  });

  function updateChat(index: number, update: Partial<SignerConfig["chats"][number]>) {
    if (!config) return;
    const chats = config.chats.map((chat, currentIndex) => currentIndex === index ? { ...chat, ...update } : chat);
    setConfig({ ...config, chats });
  }

  async function selectWorkdir() {
    try {
      const snapshot = await window.tsSigner.selectWorkdir();
      setSettings({ baseWorkdir: snapshot.baseWorkdir, activeProfile: snapshot.activeProfile, activeWorkdir: snapshot.activeWorkdir });
      setProfiles(snapshot.profiles);
      await reloadConfig();
      setHistoryPage(undefined);
      setHistoryDetails({});
      setHistoryCursor(null);
      setDialogs([]);
      setDialogsLoaded(false);
      setSelectedChats(new Set());
      setDetailChatId(undefined);
      void loadChatStatuses();
      setRuntimeSnapshot(await window.tsSigner.getRuntimeStatus());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function loadHistory(cursor?: HistoryPageResult["nextCursor"], filters = historyFilters) {
    try {
      const page = await window.tsSigner.listHistory({
        limit: 50,
        ...(cursor ? { cursor } : {}),
        ...(filters.from ? { from: new Date(filters.from).toISOString() } : {}),
        ...(filters.to ? { to: new Date(`${filters.to}T23:59:59.999`).toISOString() } : {}),
        ...(filters.trigger ? { trigger: filters.trigger } : {}),
        ...(filters.chatId ? { chatId: filters.chatId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      });
      setHistoryPage((current) => cursor && current ? { ...page, runs: [...current.runs, ...page.runs] } : page);
      setHistoryCursor(page.nextCursor);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  function updateHistoryFilter<K extends keyof typeof historyFilters>(key: K, value: (typeof historyFilters)[K]) {
    const next = { ...historyFilters, [key]: value };
    setHistoryFilters(next);
    setHistoryPage(undefined);
    setHistoryDetails({});
    setHistoryCursor(null);
    void loadHistory(undefined, next);
  }

  async function loadStats(days = statsDays, chatId = statsChatId) {
    const to = new Date();
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
    try {
      setStats(await window.tsSigner.getDailyStats({ from: from.toISOString(), to: to.toISOString(), ...(chatId ? { chatId } : {}), timezone: config?.timezone }));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }

  async function toggleHistoryDetails(runId: number) {
    if (historyDetails[runId]) {
      setHistoryDetails((current) => { const next = { ...current }; delete next[runId]; return next; });
      return;
    }
    const details = await window.tsSigner.getHistoryRun(runId);
    if (details) setHistoryDetails((current) => ({ ...current, [runId]: details }));
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">ts</div>
        <div>
          <div className="brand-name">ts-signer</div>
          <div className="brand-subtitle">Telegram 签到管理</div>
        </div>
        <div className="topbar-spacer" />
        <label className="profile-picker">
          <span>档案</span>
          <select
            aria-label="当前档案"
            value={settings?.activeProfile ?? ""}
            disabled={!settings}
            onChange={(event) => void changeProfile(event.target.value)}
          >
            {profiles.map((profile) => (
              <option key={profile.name} value={profile.name}>{profile.name}</option>
            ))}
          </select>
        </label>
        {activeProfile && <span className={`profile-status ${activeProfile.hasSession ? "status-signed-in" : activeProfile.hasCredentials ? "status-credentials" : "status-empty"}`} data-testid="profile-status">
          {activeProfile.hasSession ? "已登录" : activeProfile.hasCredentials ? "有凭据 · 未登录" : "未配置"}
        </span>}
        <button type="button" className="logout-button" onClick={() => void logoutProfile()}>登出</button>
      </header>
      <section className="welcome">
        <span className="eyebrow">DESKTOP</span>
        <h1>签到管理，从这里开始。</h1>
        <p>选择档案后，群组、运行计划与历史记录都在对应工作目录中管理。</p>
        <form className="profile-create" onSubmit={(event) => { event.preventDefault(); void createProfile(); }}>
          <input aria-label="新档案名称" value={newProfileName} onChange={(event) => setNewProfileName(event.target.value)} placeholder="新建档案名称" />
          <button type="submit" disabled={!newProfileName.trim()}>创建档案</button>
        </form>
        <section className="auth-panel" aria-label="Telegram 登录">
          <h2>Telegram 登录</h2>
          <form onSubmit={(event) => { event.preventDefault(); void startAuth(); }}>
            <input aria-label="API ID" inputMode="numeric" value={apiId} onChange={(event) => setApiId(event.target.value)} placeholder="API ID" />
            <input aria-label="API Hash" type="password" value={apiHash} onChange={(event) => setApiHash(event.target.value)} placeholder="API Hash" />
            <button type="submit" disabled={!apiId || !apiHash || Boolean(authId)}>开始登录</button>
          </form>
          {authPrompt && (
            <form onSubmit={(event) => void submitAuth(event)}>
              <label>{authPrompt.kind === "phone" ? "手机号" : authPrompt.kind === "code" ? "验证码" : "两步验证密码"}
                <input name="auth-response" autoComplete={authPrompt.kind === "password" ? "current-password" : "one-time-code"} type={authPrompt.kind === "password" ? "password" : "text"} required autoFocus />
              </label>
              <button type="submit">提交</button>
              <button type="button" onClick={() => authId && void window.tsSigner.cancelAuth(authId)}>取消登录</button>
            </form>
          )}
          {authStatus && <p role="status">{authStatus}</p>}
        </section>
        {settings && (
          <div className="workspace-path" title={settings.activeWorkdir}>
            <span>工作目录</span>
            <code>{settings.activeWorkdir}</code>
          </div>
        )}
        <div className="connection" data-testid="app-info">
          {error ? (
            <span className="connection-error">{error}</span>
          ) : appInfo ? (
            <>
              <span className="connection-dot" />
              <span>{appInfo.appName}</span>
              <span className="version">{appInfo.version}</span>
            </>
          ) : (
            <span className="loading">连接本地运行时…</span>
          )}
        </div>
      </section>
      <section className="group-panel" aria-label="群组配置">
        <div className="section-heading">
          <div><span className="eyebrow">CONFIGURATION</span><h2>群组与签到计划</h2></div>
          <button type="button" disabled={!config || busy} onClick={() => void saveConfig()}>保存配置</button>
        </div>
        {config && <div className="config-fields">
          <label>签到时间 / Cron<input aria-label="签到时间" value={config.sign_at} onChange={(event) => setConfig({ ...config, sign_at: event.target.value })} /></label>
          <label>时区<input aria-label="时区" value={config.timezone ?? ""} placeholder="系统时区" onChange={(event) => setConfig({ ...config, timezone: event.target.value || undefined })} /></label>
          <label>群间隔（秒）<input type="number" min="0" value={config.sign_interval} onChange={(event) => setConfig({ ...config, sign_interval: Number(event.target.value) })} /></label>
          <label>随机延迟（秒）<input type="number" min="0" value={config.random_seconds} onChange={(event) => setConfig({ ...config, random_seconds: Number(event.target.value) })} /></label>
          <label>回复等待（秒）<input aria-label="回复等待时间" type="number" min="5" max="300" value={config.reply_timeout_seconds} onChange={(event) => setConfig({ ...config, reply_timeout_seconds: Number(event.target.value) })} /></label>
        </div>}
        <form className="dialog-search" onSubmit={(event) => { event.preventDefault(); void loadDialogs(dialogSearch); }}>
          <input aria-label="搜索群组" value={dialogSearch} onChange={(event) => setDialogSearch(event.target.value)} placeholder="按名称、ID 或用户名搜索 Telegram 对话" />
          <button type="submit" disabled={busy}>搜索对话</button>
          {!dialogsLoaded && <button type="button" disabled={busy} onClick={() => void loadDialogs("")}>加载群组</button>}
        </form>
        <p className="dialog-count">已加载 {dialogs.length} 项{dialogCursor ? " · 还有更多" : ""} · 已选择 {config?.chats.length ?? 0} 个群组</p>
        <div className="dialog-list" role="list" aria-label="Telegram 对话列表">
          {dialogs.map((dialog) => <label className="dialog-row" key={dialog.id}>
            <input type="checkbox" checked={Boolean(config?.chats.some((chat) => String(chat.chat_id) === String(dialog.id)))} onChange={(event) => toggleDialog(dialog, event.target.checked)} />
            <span className="dialog-name">{dialog.name}</span><span className="dialog-meta">{dialog.type} · {dialog.username ? `@${dialog.username}` : dialog.id}</span>
          </label>)}
          {dialogsLoaded && dialogs.length === 0 && <p className="empty-state">没有匹配的对话。</p>}
        </div>
        {dialogCursor && <button className="load-more" type="button" disabled={busy} onClick={() => void loadDialogs(dialogSearch, dialogCursor)}>加载下一页</button>}
        {config && config.chats.length > 0 && <div className="configured-chats">
          <div className="configured-chats-heading"><h3>已配置群组</h3><div className="chat-heading-actions"><div className="chat-filters" role="group" aria-label="群组筛选">
            {([["all", "全部"], ["failed", "失败"], ["unconfirmed", "未验证结果"], ["disabled", "已停用"]] as const).map(([value, label]) => <button type="button" key={value} className={chatFilter === value ? "active" : ""} onClick={() => setChatFilter(value)}>{label}</button>)}
          </div><button type="button" className="rerun-all" aria-label="一键重跑所有失败" disabled={busy || Boolean(runtimeSnapshot?.status.activeRun) || latestFailedChatIds.length === 0} onClick={() => void rerunChats(latestFailedChatIds)}>一键重跑所有失败{latestFailedChatIds.length > 0 ? `（${latestFailedChatIds.length}）` : ""}</button></div></div>
          {selectedChats.size > 0 && <div className="bulk-toolbar" role="toolbar" aria-label="批量操作">
            <span>已选 {selectedChats.size} 个群组</span>
            <button type="button" onClick={() => applyBulkEnabled(true)}>批量启用</button>
            <button type="button" onClick={() => applyBulkEnabled(false)}>批量停用</button>
            <input aria-label="批量动作内容" value={bulkActions} onChange={(event) => setBulkActions(event.target.value)} placeholder="批量应用动作内容" />
            <button type="button" disabled={!bulkActions.trim()} onClick={applyBulkActions}>应用动作</button>
            <button type="button" onClick={() => setSelectedChats(new Set())}>清除选择</button>
          </div>}
          <div className="chat-table" role="table" aria-label="已配置群组列表" ref={chatTableRef}>
            <div className="chat-table-inner" style={{ height: chatVirtualizer.getTotalSize() }}>
            {chatVirtualizer.getVirtualItems().map((virtualRow) => {
              const { chat, index, status } = visibleChats[virtualRow.index];
              const chatId = String(chat.chat_id);
              const failed = status?.actionStatus === "failed";
              return <div className="chat-row" role="row" key={`${chat.chat_id}-${index}`} style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualRow.start}px)` }}>
                <input type="checkbox" aria-label={`选择 ${chat.name ?? chat.chat_id}`} checked={selectedChats.has(chatId)} onChange={(event) => toggleChatSelection(chatId, event.target.checked)} />
                <button type="button" className="chat-open" onClick={() => setDetailChatId(chatId)}>
                  <strong>{chat.name ?? chat.chat_id}</strong>
                  <span>{chat.enabled === false ? "已停用" : "启用"} · {status?.finishedAt ? new Date(status.finishedAt).toLocaleString() : "今日未执行"}</span>
                </button>
                <span className={`chat-badge ${failed ? "badge-failed" : status ? "badge-success" : "badge-idle"}`}>{failed ? "失败" : status ? "动作成功" : "无记录"}</span>
                <span className={`chat-badge ${status ? "badge-unverified" : "badge-idle"}`} title="当前版本只确认消息已发出，不判断签到结果">{status ? "已发送 · 未验证结果" : "待运行"}</span>
                <label className="chat-enabled"><input type="checkbox" checked={chat.enabled !== false} onChange={(event) => updateChat(index, { enabled: event.target.checked })} />启用</label>
                {failed && <button type="button" className="rerun-chat" aria-label={`重跑 ${chat.name ?? chat.chat_id}`} disabled={busy || Boolean(runtimeSnapshot?.status.activeRun)} onClick={() => void rerunChats([chatId])}>重跑</button>}
                <button type="button" onClick={() => setConfig({ ...config, chats: config.chats.filter((_item, currentIndex) => currentIndex !== index) })}>移除</button>
              </div>;
            })}
            {visibleChats.length === 0 && <p className="empty-state">没有符合筛选条件的群组。</p>}
            </div>
          </div>
        </div>}
      </section>
      <section className="runtime-panel" aria-label="运行仪表盘">
        <div className="section-heading"><div><span className="eyebrow">RUNTIME</span><h2>调度与运行</h2></div><span className={`runtime-phase phase-${runtimeSnapshot?.status.phase ?? "idle"}`}>{runtimeSnapshot?.status.phase ?? "idle"}</span></div>
        <div className="runtime-controls">
          <button type="button" disabled={busy || runtimeSnapshot?.status.phase === "scheduled"} onClick={async () => setRuntimeSnapshot(await window.tsSigner.startScheduler())}>启动调度</button>
          <button type="button" disabled={busy || runtimeSnapshot?.status.phase !== "scheduled"} onClick={async () => setRuntimeSnapshot(await window.tsSigner.stopScheduler())}>停止调度</button>
          <button type="button" disabled={busy || Boolean(runtimeSnapshot?.status.activeRun)} onClick={async () => { const started = await window.tsSigner.startRun(); if (started.runId) setAuthStatus(`运行已启动：#${started.runId}`); }}>立即运行</button>
          {runtimeSnapshot?.status.activeRun && <button type="button" onClick={() => void window.tsSigner.cancelRun(runtimeSnapshot.status.activeRun!.runId)}>取消当前轮次</button>}
        </div>
        <p className="runtime-summary">下一次运行：{runtimeSnapshot?.status.nextRunAt ? new Date(runtimeSnapshot.status.nextRunAt).toLocaleString() : "未计划"} · 进度：{runtimeSnapshot?.status.activeRun ? `${runtimeSnapshot.status.activeRun.completedChats}/${runtimeSnapshot.status.activeRun.totalChats}` : "空闲"} · 最近事件 #{runtimeSnapshot?.latestEventSequence ?? 0}</p>
        <div className="runtime-log" aria-label="运行日志">{runtimeEvents.slice(-50).map((item) => <div key={item.sequence}><span>#{item.sequence}</span><code>{describeRuntimeEvent(item.event)}</code></div>)}</div>
      </section>
      <section className="history-panel" aria-label="历史与统计">
        <div className="section-heading"><div><span className="eyebrow">HISTORY</span><h2>签到历史</h2></div><div className="history-maintenance"><button type="button" onClick={() => { if (window.confirm("清空签到历史？检查点会保留。")) void window.tsSigner.clearHistory().then(() => { setHistoryPage(undefined); void loadHistory(); void loadStats(); }); }}>清空历史</button><button type="button" onClick={() => { if (window.confirm("重置签到检查点？历史记录会保留。")) void window.tsSigner.resetCheckpoint(); }}>重置检查点</button></div></div>
        <div className="history-filters" role="group" aria-label="历史筛选">
          <label>开始日期<input type="date" aria-label="历史开始日期" value={historyFilters.from} onChange={(event) => updateHistoryFilter("from", event.target.value)} /></label>
          <label>结束日期<input type="date" aria-label="历史结束日期" value={historyFilters.to} onChange={(event) => updateHistoryFilter("to", event.target.value)} /></label>
          <label>触发方式<select aria-label="历史触发方式" value={historyFilters.trigger} onChange={(event) => updateHistoryFilter("trigger", event.target.value as typeof historyFilters.trigger)}><option value="">全部</option><option value="scheduled">定时</option><option value="manual">手动</option></select></label>
          <label>群组<select aria-label="历史群组" value={historyFilters.chatId} onChange={(event) => updateHistoryFilter("chatId", event.target.value)}><option value="">全部</option>{config?.chats.map((chat) => <option key={chat.chat_id} value={String(chat.chat_id)}>{chat.name ?? chat.chat_id}</option>)}</select></label>
          <label>结果<select aria-label="历史结果" value={historyFilters.status} onChange={(event) => updateHistoryFilter("status", event.target.value as typeof historyFilters.status)}><option value="">全部</option><option value="success">成功</option><option value="partial">部分失败</option><option value="failed">失败</option><option value="running">运行中</option></select></label>
        </div>
        <p className="dialog-count">共 {historyPage?.total ?? 0} 轮运行</p>
        <div className="history-list">
          {historyPage?.runs.map((run) => <article className="history-run" key={run.id}>
            <button type="button" className="history-run-summary" onClick={() => void toggleHistoryDetails(run.id)}><span>#{run.id} · {new Date(run.startedAt).toLocaleString()}</span><span>{run.executionStatus === "success" ? "成功" : run.executionStatus === "partial" ? "部分失败" : run.executionStatus === "failed" ? "失败" : "运行中"} · {run.trigger === "manual" ? "手动" : "定时"} · {run.successfulChats}/{run.chatCount} 群已发送</span></button>
            {historyDetails[run.id] && <div className="history-detail">{historyDetails[run.id].chats.map((chat) => <div key={chat.chatId}><strong>{chat.chatName ?? chat.chatId}</strong><span>{chat.actionStatus === "success" ? "动作成功" : "动作失败"} · {chat.confirmationStatus === "unverified" ? "结果未验证" : chat.confirmationStatus}</span>{chat.error && <p className="chat-error">错误：{chat.error}</p>}{chat.actions.map((action) => <p key={action.position}>{action.type}: {action.resultStatus}{action.errorCode ? ` · ${action.errorCode}` : ""}</p>)}{chat.replies.map((reply) => <p key={`${reply.sentMessageId}-${reply.messageId}`}>回复：{reply.text}</p>)}</div>)}</div>}
          </article>)}
          {historyPage?.runs.length === 0 && <p className="empty-state">暂无签到历史。</p>}
        </div>
        {historyCursor && <button type="button" className="load-more" onClick={() => void loadHistory(historyCursor)}>加载更多历史</button>}
        <div className="stats-heading"><div><span className="eyebrow">DAILY ACTIONS</span><h2>动作统计</h2></div><div className="stats-filters"><button type="button" onClick={() => { setStatsDays(7); void loadStats(7); }}>近 7 天</button><button type="button" onClick={() => { setStatsDays(30); void loadStats(30); }}>近 30 天</button><select aria-label="统计群组" value={statsChatId} onChange={(event) => { setStatsChatId(event.target.value); void loadStats(statsDays, event.target.value); }}><option value="">所有群组</option>{config?.chats.map((chat) => <option key={chat.chat_id} value={String(chat.chat_id)}>{chat.name ?? chat.chat_id}</option>)}</select></div></div>
        <ActionChart stats={stats} />
      </section>
      {detailChatId && config && (() => {
        const index = config.chats.findIndex((chat) => String(chat.chat_id) === detailChatId);
        if (index < 0) return null;
        const chat = config.chats[index];
        const status = chatStatuses[detailChatId];
        return <aside className="detail-drawer" aria-label="群组详情">
          <div className="detail-drawer-heading"><div><span className="eyebrow">CHAT DETAIL</span><h2>{chat.name ?? chat.chat_id}</h2></div><button type="button" onClick={() => setDetailChatId(undefined)}>关闭</button></div>
          <p className="detail-meta">ID {chat.chat_id} · {chat.enabled === false ? "已停用" : "已启用"} · {status?.finishedAt ? `最近执行 ${new Date(status.finishedAt).toLocaleString()}` : "今日未执行"}</p>
          {status?.error && <p className="chat-error">最近错误：{status.error}</p>}
          {status && <p className="detail-note">动作已发送成功；当前版本不判断签到是否被接受，等待补充回复规则。</p>}
          {status?.latestReply && <div className="latest-reply"><span>最近回复 · {status.latestReply.senderName}{status.latestReply.senderType === "bot" ? "（机器人）" : ""} · {new Date(status.latestReply.receivedAt).toLocaleString()}</span><p>{status.latestReply.text}</p></div>}
          <div className="config-fields"><label>动作间隔（秒）<input type="number" min="0" value={chat.action_interval} onChange={(event) => updateChat(index, { action_interval: Number(event.target.value) })} /></label><label>清理延迟（秒）<input type="number" min="0" value={chat.delete_after ?? ""} onChange={(event) => updateChat(index, { delete_after: event.target.value ? Number(event.target.value) : null })} /></label></div>
          {chat.actions.map((action, actionIndex) => <div className="action-edit" key={actionIndex}><select aria-label="动作类型" value={action.type} onChange={(event) => updateChat(index, { actions: chat.actions.map((item, position) => position === actionIndex ? { type: event.target.value as "send_text" | "click_keyboard_by_text", text: item.text } : item) })}><option value="send_text">发送文本</option><option value="click_keyboard_by_text">点击按钮</option></select><input aria-label="动作内容" value={action.text} onChange={(event) => updateChat(index, { actions: chat.actions.map((item, position) => position === actionIndex ? { ...item, text: event.target.value } : item) })} /><button type="button" onClick={() => updateChat(index, { actions: chat.actions.filter((_item, position) => position !== actionIndex) })} disabled={chat.actions.length < 2}>删除动作</button></div>)}
          <button type="button" onClick={() => updateChat(index, { actions: [...chat.actions, { type: "send_text", text: "签到" }] })}>添加动作</button>
          <button type="button" onClick={() => void saveConfig()}>保存配置</button>
        </aside>;
      })()}
      <section className="settings-panel" aria-label="应用设置"><div className="section-heading"><div><span className="eyebrow">SETTINGS</span><h2>数据目录</h2></div><button type="button" onClick={() => void selectWorkdir()}>更改工作目录</button></div><code>{settings?.baseWorkdir ?? "加载中…"}</code><p>当前档案：{settings?.activeProfile ?? ""} · 历史清理和检查点重置可在历史区域分别操作。</p></section>
    </main>
  );
}


function describeRuntimeEvent(event: unknown): string {
  if (!event || typeof event !== "object") return String(event);
  const value = event as Record<string, any>;
  switch (value.type) {
    case "runtime-status": {
      const status = value.status ?? {};
      const run = status.activeRun ? ` · ${status.activeRun.completedChats}/${status.activeRun.totalChats} 群` : "";
      return `状态 ${status.phase ?? "unknown"}${run}${status.errorCode ? ` · ${status.errorCode}` : ""}`;
    }
    case "run-started":
      return `开始运行 #${value.runId}（${value.trigger === "manual" ? "手动" : "定时"}，${value.chatCount} 个群）`;
    case "run-finished": {
      const result = value.result ?? {};
      const ok = (result.chats ?? []).filter((chat: { success: boolean }) => chat.success).length;
      return `运行 #${value.runId} 结束 · ${result.success ? "成功" : "失败"} · ${ok}/${result.chats?.length ?? 0} 群已发送${result.errorCode ? ` · ${result.errorCode}` : ""}`;
    }
    case "run-skipped":
      return `跳过运行 · ${value.reason}${value.message ? ` · ${value.message}` : ""}`;
    case "runtime-error":
      return `运行错误 ${value.code} · ${value.message}`;
    case "chat-started":
      return `群 ${value.chatName ?? value.chatId} 开始（第 ${Number(value.position) + 1} 个）`;
    case "chat-finished": {
      const result = value.result ?? {};
      return `群 ${result.chatName ?? result.chatId} ${result.success ? "完成" : "失败"}${result.error ? ` · ${result.error}` : ""}`;
    }
    case "action-started":
      return `动作 ${value.action?.type === "send_text" ? "发送文本" : "点击按钮"} 开始`;
    case "action-finished": {
      const result = value.result ?? {};
      return `动作 ${result.success ? "成功" : "失败"}${result.errorCode ? ` · ${result.errorCode}` : result.error ? ` · ${result.error}` : ""}`;
    }
    default:
      return JSON.stringify(event);
  }
}

function ActionChart({ stats }: { stats: DailyStatsResult }) {
  if (stats.length === 0) return <p className="empty-state">所选时间范围没有动作记录。</p>;
  const maxValue = Math.max(1, ...stats.flatMap((item) => [item.successfulActions, item.failedActions]));
  const points = (selector: (value: DailyStatsResult[number]) => number) => stats.map((item, index) => `${stats.length === 1 ? 50 : 24 + index * (752 / (stats.length - 1))},${172 - selector(item) * 150 / maxValue}`).join(" ");
  return <div className="action-chart"><svg viewBox="0 0 800 200" role="img" aria-label="每日动作成功和失败趋势"><polyline points={points((item) => item.successfulActions)} /><polyline points={points((item) => item.failedActions)} /></svg><div className="chart-legend"><span className="success-line">成功动作</span><span className="failure-line">失败动作</span></div><div className="chart-dates"><span>{stats[0].date}</span><span>{stats.at(-1)?.date}</span></div></div>;
}
