import { useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ScheduleTimePicker } from "./ScheduleTimePicker.js";
import { Input } from "@/components/ui/input.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import { APP_ICON_FILES, DEFAULT_APP_ICON, type AppIcon } from "../shared/app-icon.js";
import type { DesktopSettings } from "../shared/workspace.js";
import type { AppCredentialsStatus, AuthEvent, AuthPromptEvent, DailyStatsResult, DialogPageResult, HistoryPageResult, RuntimeSnapshot, SequencedRuntimeEvent } from "../shared/workspace.js";
import type { ChatRunStatus, SignerConfig, DialogSummary } from "@ts-signer/core";

const appIconOptions = [
  { id: "classic", label: "原版" },
  { id: "dark", label: "深色版" },
] as const;

export function App() {
  const [activePage, setActivePage] = useState<"dashboard" | "groups" | "history" | "charts" | "settings">("dashboard");
  const [settingsSection, setSettingsSection] = useState<"general" | "schedule" | "account" | "advanced">("general");
  const [appInfo, setAppInfo] = useState<AppInfo>();
  const [settings, setSettings] = useState<DesktopSettings>();
  const [savingAppIcon, setSavingAppIcon] = useState(false);
  const appIcon = settings?.appIcon ?? DEFAULT_APP_ICON;
  const appIconUrl = `/${APP_ICON_FILES[appIcon]}`;
  const [profiles, setProfiles] = useState<AccountProfile[]>([]);
  const activeProfile = profiles.find((profile) => profile.name === (settings?.activeProfile ?? "default"));
  const [error, setError] = useState<string>();
  const [newProfileName, setNewProfileName] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [appCredentials, setAppCredentials] = useState<AppCredentialsStatus>();
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [codeDelivery, setCodeDelivery] = useState<AuthEvent & { type: "auth-code-sent" }>();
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
    document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.setAttribute("href", appIconUrl);
  }, [appIconUrl]);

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
      } else if (event.type === "auth-code-sent") {
        setCodeDelivery(event);
      } else if (event.type === "auth-finished") {
        setAuthPrompt(undefined);
        setAuthId(undefined);
        setCodeDelivery(undefined);
        setAuthStatus(`登录成功：${event.user.firstName ?? event.user.id}`);
        void window.tsSigner.listProfiles().then(setProfiles).catch(() => {});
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
    window.tsSigner.getAppCredentials().then(setAppCredentials).catch(() => setAppCredentials(null));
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
      const { profiles: nextProfiles, ...nextSettings } = await window.tsSigner.selectProfile(name);
      setSettings(nextSettings);
      setProfiles(nextProfiles);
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
      const { profiles: nextProfiles, ...nextSettings } = await window.tsSigner.createProfile(newProfileName);
      setSettings(nextSettings);
      setProfiles(nextProfiles);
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
      const entered = apiId.trim() || apiHash.trim() ? { apiId: Number(apiId), apiHash: apiHash.trim() } : undefined;
      const started = await window.tsSigner.startAuth(entered);
      if (entered) {
        setAppCredentials(await window.tsSigner.getAppCredentials());
        setEditingCredentials(false);
        setApiHash("");
      }
      setAuthId(started.authId);
      setCodeDelivery(undefined);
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

  async function deleteDetailChat(index: number) {
    if (!config) return;
    const chat = config.chats[index];
    if (!chat) return;
    if (!window.confirm(`删除群组「${chat.name ?? chat.chat_id}」？保存后生效。`)) return;
    const next = { ...config, chats: config.chats.filter((_item, currentIndex) => currentIndex !== index) };
    setConfig(next);
    setBusy(true);
    try {
      const saved = await window.tsSigner.updateConfig({ expectedRevision: configRevision, config: next });
      setConfig(saved.config);
      setConfigRevision(saved.revision);
      setSelectedChats((current) => { const selected = new Set(current); selected.delete(String(chat.chat_id)); return selected; });
      setDetailChatId(undefined);
      setError(undefined);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setBusy(false);
    }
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
      const { profiles: nextProfiles, ...nextSettings } = await window.tsSigner.selectWorkdir();
      setSettings(nextSettings);
      setProfiles(nextProfiles);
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

  async function selectAppIcon(nextIcon: AppIcon) {
    if (!settings || savingAppIcon || nextIcon === appIcon) return;
    setSavingAppIcon(true);
    try {
      await window.tsSigner.setAppIcon(nextIcon);
      setSettings((current) => current && { ...current, appIcon: nextIcon });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSavingAppIcon(false);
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

  const pageTitle = ({ dashboard: "仪表盘", groups: "群组", history: "历史", charts: "统计", settings: "设置" } as const)[activePage];
  const phase = runtimeSnapshot?.status.phase ?? "idle";
  const phaseLabel = phase === "scheduled" ? "调度已启动" : phase === "running" ? "正在运行" : phase === "paused" ? "已暂停" : phase === "error" ? "运行异常" : "调度已停止";
  const totalChats = config?.chats.length ?? 0;
  const successfulChats = Object.values(chatStatuses).filter((status) => status.actionStatus === "success").length;
  const failedChats = Object.values(chatStatuses).filter((status) => status.actionStatus === "failed").length;
  const allVisibleSelected = visibleChats.length > 0 && visibleChats.every(({ chat }) => selectedChats.has(String(chat.chat_id)));
  const runNow = async () => { const started = await window.tsSigner.startRun(); if (started.runId) setAuthStatus(`运行已启动：#${started.runId}`); };
  const toggleAllVisible = () => setSelectedChats(allVisibleSelected ? new Set() : new Set(visibleChats.map(({ chat }) => String(chat.chat_id))));
  const clearHistory = () => { if (window.confirm("清空签到历史？检查点会保留。")) void window.tsSigner.clearHistory().then(() => { setHistoryPage(undefined); void loadHistory(); void loadStats(); }); };
  const resetCheckpoint = () => { if (window.confirm("重置签到检查点？历史记录会保留。")) void window.tsSigner.resetCheckpoint(); };

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <button type="button" className="workspace" onClick={() => setActivePage("settings")}>
          <img className="ws-logo" src={appIconUrl} alt="" width={28} height={28} />
          <span className="ws-copy"><span className="ws-name">ts-signer</span><span className="ws-sub">{settings?.activeProfile ?? "加载中"} · {activeProfile?.hasSession ? "已登录" : "未登录"}</span></span>
          <Icon name="chevron-down" className="chev" />
        </button>
        <nav className="nav" aria-label="主导航">
          <div className="nav-label">概览</div>
          <NavItem page="dashboard" current={activePage} label="仪表盘" icon="grid" onSelect={setActivePage} />
          <NavItem page="groups" current={activePage} label="群组" icon="users" count={totalChats} onSelect={setActivePage} />
          <NavItem page="history" current={activePage} label="历史" icon="clock" onSelect={setActivePage} />
          <NavItem page="charts" current={activePage} label="统计" icon="chart" onSelect={setActivePage} />
          <div className="nav-label">系统</div>
          <NavItem page="settings" current={activePage} label="设置" icon="gear" onSelect={setActivePage} />
        </nav>
        <div className="sidebar-foot">
          <div className="avatar">{(settings?.activeProfile ?? "T").slice(0, 1).toUpperCase()}</div>
          <div><div className="foot-name">{settings?.activeProfile ?? "default"}</div><div className="foot-sub"><span className={`dot ${phase === "scheduled" ? "dot-green" : "dot-muted"}`} />{phaseLabel}</div></div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="crumbs"><span>ts-signer</span><span className="sep">/</span><span className="crumb-current">{pageTitle}</span></div>
          <div className="top-actions">
            <label className="profile-picker"><span>档案</span>{settings ? <Select value={settings.activeProfile} onValueChange={(name) => void changeProfile(name)}><SelectTrigger aria-label="当前档案" size="sm" className="h-[26px] min-w-[88px] border-border bg-white/[0.025] px-2 text-[11.5px] text-[var(--text-2)]"><SelectValue /></SelectTrigger><SelectContent position="popper" align="end" className="min-w-(--radix-select-trigger-width)">{profiles.map((profile) => <SelectItem key={profile.name} value={profile.name} className="text-xs">{profile.name}</SelectItem>)}</SelectContent></Select> : <span>加载中…</span>}</label>
            <span className={`status-pill ${activeProfile?.hasSession ? "is-online" : "is-muted"}`} data-testid="profile-status">{activeProfile?.hasSession ? "已登录" : appCredentials ? "有凭据 · 未登录" : "未配置"}</span>
            <button type="button" className="logout-button" onClick={() => void logoutProfile()}>登出</button>
          </div>
        </header>
        <div className="content">
          <section className="page" data-page="dashboard" hidden={activePage !== "dashboard"}>
            <div className="page-head"><div><h1 className="page-title">仪表盘</h1><div className="page-sub">今日已执行 {successfulChats} 个群 · 下次运行 {runtimeSnapshot?.status.nextRunAt ? new Date(runtimeSnapshot.status.nextRunAt).toLocaleString() : "未计划"}</div></div><div className="page-actions"><button type="button" className="btn" disabled={busy || phase === "scheduled"} onClick={async () => setRuntimeSnapshot(await window.tsSigner.startScheduler())}><Icon name="play" />启动调度</button><button type="button" className="btn" disabled={busy || phase !== "scheduled"} onClick={async () => setRuntimeSnapshot(await window.tsSigner.stopScheduler())}><Icon name="pause" />停止调度</button><button type="button" className="btn btn-primary" disabled={busy || Boolean(runtimeSnapshot?.status.activeRun)} onClick={() => void runNow()}><Icon name="play" />立即运行</button></div></div>
            <div className="stats"><Stat label="下次运行" value={runtimeSnapshot?.status.nextRunAt ? formatTime(runtimeSnapshot.status.nextRunAt) : "未计划"} foot={runtimeSnapshot?.status.nextRunAt ? new Date(runtimeSnapshot.status.nextRunAt).toLocaleDateString() : "等待调度"} /><Stat label="今日完成" value={`${successfulChats}/${totalChats}`} foot={failedChats > 0 ? `${failedChats} 个群失败` : "暂无失败群"} /><Stat label="最近一轮" value={runtimeSnapshot?.status.lastRun ? (runtimeSnapshot.status.lastRun.success ? "成功" : "有失败") : "未运行"} foot={runtimeSnapshot?.status.lastRun?.runId ? `#${runtimeSnapshot.status.lastRun.runId}` : "尚无记录"} /><Stat label="失败待处理" value={String(latestFailedChatIds.length)} foot={latestFailedChatIds.length ? "可一键重跑" : "无需处理"} /></div>
            <div className="grid-2"><div className="panel"><div className="panel-head"><div><div className="panel-title">签到趋势</div><div className="panel-sub">最近 7 天动作执行</div></div><div className="legend"><span className="legend-item"><i className="legend-swatch success" />成功</span><span className="legend-item"><i className="legend-swatch failure" />失败</span></div></div><div className="panel-body"><ActionChart stats={stats} /></div></div><div className="panel"><div className="panel-head"><div><div className="panel-title">运行状态</div><div className="panel-sub">最近 50 条事件</div></div><span className={`chip ${phase === "scheduled" ? "c-ok" : phase === "error" ? "c-err" : "c-mute"}`}><span className="dot" />{phaseLabel}</span></div><div className="panel-body"><div className="runtime-summary">进度：{runtimeSnapshot?.status.activeRun ? `${runtimeSnapshot.status.activeRun.completedChats}/${runtimeSnapshot.status.activeRun.totalChats}` : "空闲"} · 最近事件 #{runtimeSnapshot?.latestEventSequence ?? 0}</div><div className="runtime-log" aria-label="运行日志">{runtimeEvents.slice(-12).map((item) => <div key={item.sequence}><span>#{item.sequence}</span><code>{describeRuntimeEvent(item.event)}</code></div>)}</div>{runtimeSnapshot?.status.activeRun && <button type="button" className="btn btn-danger" onClick={() => void window.tsSigner.cancelRun(runtimeSnapshot.status.activeRun!.runId)}>取消当前轮次</button>}</div></div></div>
          </section>

          <section className="page" data-page="groups" hidden={activePage !== "groups"}>
            <div className="page-head"><div><h1 className="page-title">群组</h1><div className="page-sub">{totalChats} 个群组 · {successfulChats} 个今日完成 · {failedChats} 个失败</div></div><div className="page-actions"><button type="button" className="btn" disabled={busy} onClick={() => void loadDialogs(dialogSearch)}><Icon name="refresh" />刷新对话</button><button type="button" className="btn btn-primary" onClick={() => setDialogsLoaded(false)}><Icon name="plus" />添加群组</button><button type="button" className="btn" disabled={!config || busy} onClick={() => void saveConfig()}>保存配置</button></div></div>
            <div className="panel"><div className="toolbar"><div className="field"><Icon name="search" /><input aria-label="搜索群组" value={dialogSearch} onChange={(event) => setDialogSearch(event.target.value)} placeholder="搜索名称、ID 或 @username" /></div><div className="filters" role="group" aria-label="群组筛选">{(['all', 'failed', 'unconfirmed', 'disabled'] as const).map((value) => <button type="button" key={value} className={`filter ${chatFilter === value ? "on" : ""}`} onClick={() => setChatFilter(value)}>{value === "all" ? "全部" : value === "failed" ? "失败" : value === "unconfirmed" ? "未确认" : "已停用"}<span className="n">{value === "all" ? totalChats : value === "failed" ? failedChats : value === "unconfirmed" ? Object.values(chatStatuses).filter((status) => status.confirmationStatus === "unverified").length : config?.chats.filter((chat) => chat.enabled === false).length ?? 0}</span></button>)}</div><div className="spacer" /><button type="button" className="rerun-all" disabled={busy || Boolean(runtimeSnapshot?.status.activeRun) || latestFailedChatIds.length === 0} onClick={() => void rerunChats(latestFailedChatIds)}>一键重跑所有失败{latestFailedChatIds.length > 0 ? `（${latestFailedChatIds.length}）` : ""}</button></div>
              {selectedChats.size > 0 && <div className="bulk-toolbar" role="toolbar" aria-label="批量操作"><span>已选 {selectedChats.size} 个群组</span><button type="button" onClick={() => applyBulkEnabled(true)}>批量启用</button><button type="button" onClick={() => applyBulkEnabled(false)}>批量停用</button><input aria-label="批量动作内容" value={bulkActions} onChange={(event) => setBulkActions(event.target.value)} placeholder="批量应用动作内容" /><button type="button" disabled={!bulkActions.trim()} onClick={applyBulkActions}>应用动作</button><button type="button" onClick={() => setSelectedChats(new Set())}>清除选择</button></div>}
              <div className="chat-table" role="table" aria-label="已配置群组列表" ref={chatTableRef}><div className="chat-table-head"><button type="button" className={`checkbox ${allVisibleSelected ? "on" : ""}`} aria-label="全选群组" onClick={toggleAllVisible}><Icon name="check" /></button><span>群组</span><span>今日</span><span>上次运行</span><span>结果</span><span>启用</span><span>操作</span></div><div className="chat-table-inner" style={{ height: chatVirtualizer.getTotalSize() }}>{chatVirtualizer.getVirtualItems().map((virtualRow) => { const { chat, index, status } = visibleChats[virtualRow.index]; const chatId = String(chat.chat_id); const failed = status?.actionStatus === "failed"; return <div className="chat-row" role="row" key={`${chat.chat_id}-${index}`} style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualRow.start}px)` }}><button type="button" className={`checkbox ${selectedChats.has(chatId) ? "on" : ""}`} aria-label={`选择 ${chat.name ?? chat.chat_id}`} onClick={() => toggleChatSelection(chatId, !selectedChats.has(chatId))}><Icon name="check" /></button><button type="button" className="chat-open" onClick={() => setDetailChatId(chatId)}><span className="chat-avatar">{(chat.name ?? chatId).slice(0, 1).toUpperCase()}</span><span className="chat-copy"><strong>{chat.name ?? chat.chat_id}</strong><span className="chat-id">{chat.chat_id}</span></span></button><span className={`chat-badge ${failed ? "badge-failed" : status ? "badge-success" : "badge-idle"}`}>{failed ? "失败" : status ? "动作成功" : "无记录"}</span><span className="chat-time">{status?.finishedAt ? new Date(status.finishedAt).toLocaleString() : "今日未执行"}</span><span className={`chat-badge ${status ? "badge-unverified" : "badge-idle"}`} title="当前版本只确认消息已发出，不判断签到结果">{status ? "已发送 · 未验证结果" : "待运行"}</span><Switch checked={chat.enabled !== false} className="switch" aria-label={`启用 ${chat.name ?? chat.chat_id}`} onCheckedChange={(checked) => updateChat(index, { enabled: checked })} />{failed ? <button type="button" className="rerun-chat" aria-label={`重跑 ${chat.name ?? chat.chat_id}`} disabled={busy || Boolean(runtimeSnapshot?.status.activeRun)} onClick={() => void rerunChats([chatId])}>重跑</button> : <button type="button" className="btn-ghost" onClick={() => setDetailChatId(chatId)}>详情</button>}</div>; })}{visibleChats.length === 0 && <p className="empty-state">没有符合筛选条件的群组。</p>}</div></div>
            </div>
            <div className="panel add-groups"><div className="panel-head"><div><div className="panel-title">从 Telegram 对话添加</div><div className="panel-sub">搜索并勾选对话，保存后生效</div></div><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void loadDialogs(dialogSearch)}>{dialogsLoaded ? "重新加载" : "加载对话"}</button></div><div className="panel-body"><form className="dialog-search" onSubmit={(event) => { event.preventDefault(); void loadDialogs(dialogSearch); }}><div className="field"><Icon name="search" /><input aria-label="搜索群组" value={dialogSearch} onChange={(event) => setDialogSearch(event.target.value)} placeholder="按名称、ID 或用户名搜索 Telegram 对话" /></div><button type="submit" className="btn btn-sm" disabled={busy}>搜索</button></form><p className="dialog-count">已加载 {dialogs.length} 项{dialogCursor ? " · 还有更多" : ""} · 已选择 {config?.chats.length ?? 0} 个群组</p><div className="dialog-list" role="list" aria-label="Telegram 对话列表">{dialogs.map((dialog) => <label className="dialog-row" key={dialog.id}><input type="checkbox" checked={Boolean(config?.chats.some((chat) => String(chat.chat_id) === String(dialog.id)))} onChange={(event) => toggleDialog(dialog, event.target.checked)} /><span className="dialog-name">{dialog.name}</span><span className="dialog-meta">{dialog.type} · {dialog.username ? `@${dialog.username}` : dialog.id}</span></label>)}{dialogsLoaded && dialogs.length === 0 && <p className="empty-state">没有匹配的对话。</p>}</div>{dialogCursor && <button className="load-more btn btn-sm" type="button" disabled={busy} onClick={() => void loadDialogs(dialogSearch, dialogCursor)}>加载下一页</button>}</div></div>
          </section>

          <section className="page" data-page="history" hidden={activePage !== "history"}>
            <div className="page-head"><div><h1 className="page-title">历史</h1><div className="page-sub">共 {historyPage?.total ?? 0} 轮运行 · 数据保存在本地 history.sqlite</div></div><div className="page-actions"><button type="button" className="btn" onClick={() => void loadHistory()}>刷新</button></div></div>
            <div className="panel"><div className="toolbar history-filters" role="group" aria-label="历史筛选"><label className="field"><span>开始</span><input type="date" aria-label="历史开始日期" value={historyFilters.from} onChange={(event) => updateHistoryFilter("from", event.target.value)} /></label><label className="field"><span>结束</span><input type="date" aria-label="历史结束日期" value={historyFilters.to} onChange={(event) => updateHistoryFilter("to", event.target.value)} /></label><label className="select">触发<select aria-label="历史触发方式" value={historyFilters.trigger} onChange={(event) => updateHistoryFilter("trigger", event.target.value as typeof historyFilters.trigger)}><option value="">全部</option><option value="scheduled">定时</option><option value="manual">手动</option></select></label><label className="select">群组<select aria-label="历史群组" value={historyFilters.chatId} onChange={(event) => updateHistoryFilter("chatId", event.target.value)}><option value="">全部</option>{config?.chats.map((chat) => <option key={chat.chat_id} value={String(chat.chat_id)}>{chat.name ?? chat.chat_id}</option>)}</select></label><label className="select">结果<select aria-label="历史结果" value={historyFilters.status} onChange={(event) => updateHistoryFilter("status", event.target.value as typeof historyFilters.status)}><option value="">全部</option><option value="success">成功</option><option value="partial">部分失败</option><option value="failed">失败</option><option value="running">运行中</option></select></label><div className="spacer" /><span className="muted">显示最近 {historyPage?.runs.length ?? 0} 条</span></div><div className="runlist">{historyPage?.runs.map((run) => <article className={`history-run ${historyDetails[run.id] ? "open" : ""}`} key={run.id}><button type="button" className="history-run-summary" onClick={() => void toggleHistoryDetails(run.id)}><Icon name="chevron-right" className="chev" /><span className="run-id">#{run.id}</span><span className="run-time">{new Date(run.startedAt).toLocaleString()}</span><span className="run-trigger">{run.trigger === "manual" ? "手动" : "定时"}</span><span className={`chip ${run.executionStatus === "success" ? "c-ok" : run.executionStatus === "failed" ? "c-err" : "c-warn"}`}><span className="dot" />{run.executionStatus === "success" ? "成功" : run.executionStatus === "partial" ? "部分失败" : run.executionStatus === "failed" ? "失败" : "运行中"}</span><span className="run-dur">{run.successfulChats}/{run.chatCount} 群</span></button>{historyDetails[run.id] && <div className="history-detail">{historyDetails[run.id].chats.map((chat) => <div className="chat-result" key={chat.chatId}><strong>{chat.chatName ?? chat.chatId}</strong><span className={`chip ${chat.actionStatus === "success" ? "c-ok" : "c-err"}`}><span className="dot" />{chat.actionStatus === "success" ? "动作成功" : "动作失败"}</span><span className="muted">{chat.confirmationStatus === "unverified" ? "结果未验证" : chat.confirmationStatus}</span>{chat.error && <p className="chat-error">错误：{chat.error}</p>}{chat.actions.map((action) => <p key={action.position}>{action.type}: {action.resultStatus}{action.errorCode ? ` · ${action.errorCode}` : ""}</p>)}{chat.replies.map((reply) => <p key={`${reply.sentMessageId}-${reply.messageId}`}>回复：{reply.text}</p>)}</div>)}</div>}</article>)}{historyPage?.runs.length === 0 && <p className="empty-state">暂无签到历史。</p>}</div>{historyCursor && <button type="button" className="load-more btn btn-sm" onClick={() => void loadHistory(historyCursor)}>加载更多历史</button>}</div>
          </section>

          <section className="page" data-page="charts" hidden={activePage !== "charts"}>
            <div className="page-head"><div><h1 className="page-title">统计</h1><div className="page-sub">按本地时区聚合 · {config?.timezone ?? "系统时区"}</div></div><div className="page-actions stats-filters"><button type="button" className={`btn btn-sm ${statsDays === 7 ? "btn-primary" : ""}`} onClick={() => { setStatsDays(7); void loadStats(7); }}>近 7 天</button><button type="button" className={`btn btn-sm ${statsDays === 30 ? "btn-primary" : ""}`} onClick={() => { setStatsDays(30); void loadStats(30); }}>近 30 天</button><select className="select" aria-label="统计群组" value={statsChatId} onChange={(event) => { setStatsChatId(event.target.value); void loadStats(statsDays, event.target.value); }}><option value="">所有群组</option>{config?.chats.map((chat) => <option key={chat.chat_id} value={String(chat.chat_id)}>{chat.name ?? chat.chat_id}</option>)}</select></div></div>
            <div className="stats"><Stat label="动作成功" value={String(stats.reduce((sum, item) => sum + item.successfulActions, 0))} foot="所选范围" /><Stat label="动作失败" value={String(stats.reduce((sum, item) => sum + item.failedActions, 0))} foot="所选范围" /><Stat label="成功群次" value={String(stats.reduce((sum, item) => sum + item.successfulChats, 0))} foot="按轮次统计" /><Stat label="失败群次" value={String(stats.reduce((sum, item) => sum + item.failedChats, 0))} foot="按轮次统计" /></div>
            <div className="panel"><div className="panel-head"><div><div className="panel-title">每日动作趋势</div><div className="panel-sub">成功与失败动作数</div></div></div><div className="panel-body"><ActionChart stats={stats} /></div></div>
          </section>

          <section className="page" data-page="settings" hidden={activePage !== "settings"}>
            <div className="page-head">
              <div><h1 className="page-title">设置</h1><div className="page-sub">所有数据保存在本地，不会上传到任何服务器</div></div>
            </div>
            <div className="settings">
              <nav className="settings-nav" aria-label="设置分类">
                <button type="button" className={settingsSection === "general" ? "on" : ""} onClick={() => setSettingsSection("general")}>通用</button>
                <button type="button" className={settingsSection === "schedule" ? "on" : ""} onClick={() => setSettingsSection("schedule")}>调度</button>
                <button type="button" className={settingsSection === "account" ? "on" : ""} onClick={() => setSettingsSection("account")}>账号</button>
                <button type="button" className={settingsSection === "advanced" ? "on" : ""} onClick={() => setSettingsSection("advanced")}>高级</button>
              </nav>
              <div className="settings-content">
                {settingsSection === "general" && (
                  <div className="panel">
                    <div className="panel-head"><div><div className="panel-title">通用</div><div className="panel-sub">工作目录与当前档案</div></div></div>
                    <div className="rows">
                      <div className="row">
                        <div><div className="row-title">工作目录</div><div className="row-sub">存放 config.json、history.sqlite 与 session</div></div>
                        <div className="row-actions"><span className="mono">{settings?.baseWorkdir ?? "加载中…"}</span><button type="button" className="btn btn-sm" onClick={() => void selectWorkdir()}>更改</button></div>
                      </div>
                      <div className="row">
                        <div><div className="row-title">当前档案</div><div className="row-sub">群组配置、会话和历史按档案隔离</div></div>
                        <span className="mono">{settings?.activeProfile ?? "default"}</span>
                      </div>
                      <div className="row app-icon-row">
                        <div className="row-title" id="app-icon-label">应用图标</div>
                        <div className="row-actions app-icon-options" role="group" aria-labelledby="app-icon-label">
                          {appIconOptions.map(({ id, label }) => (
                            <button
                              key={id}
                              type="button"
                              className="app-icon-option"
                              aria-pressed={appIcon === id}
                              disabled={!settings || savingAppIcon}
                              onClick={() => void selectAppIcon(id)}
                            >
                              <img src={`/${APP_ICON_FILES[id]}`} alt="" width={32} height={32} />
                              <span>{label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="row">
                        <div><div className="row-title">应用连接</div><div className="row-sub">main / preload / core 状态</div></div>
                        <span className={`chip ${error ? "c-err" : "c-ok"}`} data-testid="app-info"><span className="dot" />{error ? "连接异常" : appInfo ? `${appInfo.appName} ${appInfo.version}` : "连接中…"}</span>
                      </div>
                    </div>
                  </div>
                )}
                {settingsSection === "schedule" && (
                  <div className="panel">
                    <div className="section-heading panel-head"><div><div className="panel-title">调度</div><div className="panel-sub">签到时间、时区与运行间隔</div></div><button type="button" className="btn btn-primary" disabled={!config || busy} onClick={() => void saveConfig()}>保存配置</button></div>
                    <div className="panel-body">
                      {config && <div className="config-fields">
                        <ScheduleTimePicker
                          schedule={config.sign_at}
                          disabled={busy}
                          onChange={(schedule) => setConfig((current) => current && { ...current, sign_at: schedule })}
                        />
                        <label>时区<input aria-label="时区" value={config.timezone ?? ""} placeholder="系统时区" onChange={(event) => setConfig({ ...config, timezone: event.target.value || undefined })} /></label>
                        <label>群间隔（秒）<Input aria-label="群间隔" type="number" min="0" value={config.sign_interval} onChange={(event) => setConfig({ ...config, sign_interval: Number(event.target.value) })} /></label>
                        <label>随机延迟（秒）<Input aria-label="随机延迟" type="number" min="0" value={config.random_seconds} onChange={(event) => setConfig({ ...config, random_seconds: Number(event.target.value) })} /></label>
                        <label>回复等待（秒）<Input aria-label="回复等待时间" type="number" min="5" max="300" value={config.reply_timeout_seconds} onChange={(event) => setConfig({ ...config, reply_timeout_seconds: Number(event.target.value) })} /></label>
                      </div>}
                    </div>
                  </div>
                )}
                {settingsSection === "account" && (
                  <div className="settings-stack">
                    <div className="panel">
                      <div className="panel-head"><div><div className="panel-title">档案</div><div className="panel-sub">创建或切换 Telegram 账号</div></div></div>
                      <div className="panel-body"><form className="profile-create" onSubmit={(event) => { event.preventDefault(); void createProfile(); }}><input aria-label="新档案名称" value={newProfileName} onChange={(event) => setNewProfileName(event.target.value)} placeholder="新建档案名称" /><button type="submit" className="btn" disabled={!newProfileName.trim()}>创建档案</button></form></div>
                    </div>
                    <div className="panel auth-panel">
                      <div className="panel-head"><div><div className="panel-title">Telegram 登录</div><div className="panel-sub">登录成功后即可读取对话和运行签到</div></div></div>
                      <div className="panel-body">
                        {appCredentials && !editingCredentials ? (
                          <div className="credentials-row">
                            <div><div className="row-title">应用级 API 凭据</div><div className="row-sub">{appCredentials.source === "env" ? "来自 .env / 环境变量" : "已保存在本机应用数据目录"} · 所有档案共用</div></div>
                            <div className="row-actions"><span className="mono" data-testid="app-credentials">ID {appCredentials.apiId} · Hash {appCredentials.apiHash}</span>{appCredentials.source === "env" ? <span className="muted">由开发环境 .env 提供</span> : <button type="button" className="btn btn-sm" onClick={() => { setEditingCredentials(true); setApiId(appCredentials.apiId); setApiHash(""); }}>更换</button>}</div>
                          </div>
                        ) : (
                          <form className="credentials-form" onSubmit={(event) => { event.preventDefault(); void startAuth(); }}><input aria-label="API ID" inputMode="numeric" value={apiId} onChange={(event) => setApiId(event.target.value)} placeholder="API ID" /><input aria-label="API Hash" type="password" value={apiHash} onChange={(event) => setApiHash(event.target.value)} placeholder="32 位 API Hash" /><button type="submit" className="btn btn-primary" disabled={!apiId.trim() || apiHash.trim().length !== 32 || Boolean(authId)}>{appCredentials ? "保存并登录" : "开始登录"}</button>{appCredentials && <button type="button" className="btn" onClick={() => { setEditingCredentials(false); setApiId(""); setApiHash(""); }}>取消</button>}</form>
                        )}
                        {appCredentials && !authId && !authPrompt && <div className="auth-actions"><button type="button" className="btn btn-primary" onClick={() => void startAuth()}>使用此凭据登录</button><span className="muted">下一步输入手机号与验证码</span></div>}
                        {authPrompt && <form className="auth-response-form" onSubmit={(event) => void submitAuth(event)}><label>{authPrompt.kind === "phone" ? "手机号（含国家码，如 +8613800000000）" : authPrompt.kind === "code" ? "验证码" : "两步验证密码"}<input name="auth-response" autoComplete={authPrompt.kind === "password" ? "current-password" : "one-time-code"} type={authPrompt.kind === "password" ? "password" : "text"} required autoFocus /></label><button type="submit" className="btn btn-primary">提交</button><button type="button" className="btn" onClick={() => authId && void window.tsSigner.cancelAuth(authId)}>取消登录</button></form>}
                        {codeDelivery && authPrompt?.kind === "code" && <p className="status-message" data-testid="code-delivery">验证码已发送：{describeCodeDelivery(codeDelivery.delivery)}</p>}
                        {authStatus && <p role="status" className="status-message">{authStatus}</p>}
                        {authId && !authPrompt && <button type="button" className="btn btn-sm" onClick={() => void window.tsSigner.cancelAuth(authId)}>取消登录</button>}
                      </div>
                    </div>
                  </div>
                )}
                {settingsSection === "advanced" && (
                  <div className="panel">
                    <div className="panel-head"><div><div className="panel-title">高级</div><div className="panel-sub">危险操作不可撤销</div></div></div>
                    <div className="rows">
                      <div className="row"><div><div className="row-title">清空历史记录</div><div className="row-sub">删除运行记录与观察到的回复，保留检查点、配置和登录状态</div></div><button type="button" className="btn btn-sm btn-danger" onClick={clearHistory}>清空历史</button></div>
                      <div className="row"><div><div className="row-title">重置调度检查点</div><div className="row-sub">清空「今日已签」标记，下一次调度会立即再跑一轮，历史保留</div></div><button type="button" className="btn btn-sm btn-danger" onClick={resetCheckpoint}>重置检查点</button></div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>
      {detailChatId && config && (() => { const index = config.chats.findIndex((chat) => String(chat.chat_id) === detailChatId); if (index < 0) return null; const chat = config.chats[index]; const status = chatStatuses[detailChatId]; return <aside className="detail-drawer" aria-label="群组详情"><div className="detail-drawer-heading"><div><div className="drawer-title">{chat.name ?? chat.chat_id}</div><div className="detail-meta">ID {chat.chat_id}</div></div><button type="button" className="drawer-close" onClick={() => setDetailChatId(undefined)}>×</button></div><div className="drawer-section"><div className="section-title">概览</div><div className="kv"><span>状态</span><span className={`chip ${status?.actionStatus === "failed" ? "c-err" : status ? "c-ok" : "c-mute"}`}><span className="dot" />{status?.actionStatus === "failed" ? "失败" : status ? "已发送 · 未验证" : "无记录"}</span></div><div className="kv"><span>最近执行</span><span>{status?.finishedAt ? new Date(status.finishedAt).toLocaleString() : "今日未执行"}</span></div><div className="kv"><span>启用</span><Switch checked={chat.enabled !== false} className="switch" aria-label="启用群组" onCheckedChange={(checked) => updateChat(index, { enabled: checked })} /></div>{status?.error && <p className="chat-error">最近错误：{status.error}</p>}{status?.latestReply && <div className="latest-reply"><span>最近回复 · {status.latestReply.senderName}{status.latestReply.senderType === "bot" ? "（机器人）" : ""} · {new Date(status.latestReply.receivedAt).toLocaleString()}</span><p>{status.latestReply.text}</p></div>}</div><div className="drawer-section"><div className="section-title">动作 <span className="muted">按顺序执行</span></div>{chat.actions.map((action, actionIndex) => <div className="action-card" key={actionIndex}><div className="top"><span className="tag">{action.type === "send_text" ? "TEXT" : "BUTTON"}</span><span>动作 {actionIndex + 1}</span></div><input aria-label="动作内容" value={action.text} onChange={(event) => updateChat(index, { actions: chat.actions.map((item, position) => position === actionIndex ? { ...item, text: event.target.value } : item) })} /><div className="meta"><select aria-label="动作类型" value={action.type} onChange={(event) => updateChat(index, { actions: chat.actions.map((item, position) => position === actionIndex ? { type: event.target.value as "send_text" | "click_keyboard_by_text", text: item.text } : item) })}><option value="send_text">发送文本</option><option value="click_keyboard_by_text">点击按钮</option></select><button type="button" className="btn-ghost danger" disabled={chat.actions.length < 2} onClick={() => updateChat(index, { actions: chat.actions.filter((_item, position) => position !== actionIndex) })}>删除</button></div></div>)}<button type="button" className="btn btn-sm" onClick={() => updateChat(index, { actions: [...chat.actions, { type: "send_text", text: "签到" }] })}>添加动作</button></div><div className="drawer-section"><div className="section-title">运行参数</div><div className="config-fields"><label>动作间隔（秒）<input type="number" min="0" value={chat.action_interval} onChange={(event) => updateChat(index, { action_interval: Number(event.target.value) })} /></label><label>清理延迟（秒）<input type="number" min="0" value={chat.delete_after ?? ""} onChange={(event) => updateChat(index, { delete_after: event.target.value ? Number(event.target.value) : null })} /></label></div></div><div className="drawer-foot"><button type="button" className="btn btn-sm btn-danger drawer-delete" disabled={busy} onClick={() => void deleteDetailChat(index)}>删除群组</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => setDetailChatId(undefined)}>取消</button><button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void saveConfig()}>保存更改</button></div></aside>; })()}
      {error && <div className="toast err"><span className="toast-dot" />{error}</div>}
    </main>
  );
}

type IconName = "grid" | "users" | "clock" | "chart" | "gear" | "search" | "play" | "pause" | "refresh" | "plus" | "check" | "chevron-down" | "chevron-right";

function Icon({ name, className }: { name: IconName; className?: string }) {
  const paths: Record<IconName, React.ReactNode> = {
    grid: <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1.2" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1.2" /><rect x="9" y="9" width="4.5" height="4.5" rx="1.2" /></>,
    users: <><circle cx="6" cy="6.2" r="2.4" /><path d="M2.2 13.2c0-2 1.7-3.4 3.8-3.4s3.8 1.4 3.8 3.4" /><path d="M10.4 4.1a2.2 2.2 0 0 1 0 4.2" /><path d="M11.4 9.9c1.5.3 2.4 1.5 2.4 3.1" /></>,
    clock: <><circle cx="8" cy="8" r="5.6" /><path d="M8 5.1V8l1.9 1.2" /></>,
    chart: <><path d="M2.4 12.6 6 8.9l2.6 2.1 5-6" /><path d="M13.6 8.4V5h-3.4" /></>,
    gear: <><circle cx="8" cy="8" r="2.1" /><path d="M8 1.9v1.5M8 12.6v1.5M1.9 8h1.5M12.6 8h1.5M3.7 3.7l1.1 1.1M11.2 11.2l1.1 1.1M12.3 3.7l-1.1 1.1M4.8 11.2l-1.1 1.1" /></>,
    search: <><circle cx="7.2" cy="7.2" r="4.4" /><path d="m10.5 10.5 3 3" /></>,
    play: <path d="M5.6 3.9v8.2l6.6-4.1z" fill="currentColor" stroke="none" />,
    pause: <><rect x="5" y="4" width="2" height="8" rx=".6" fill="currentColor" stroke="none" /><rect x="9" y="4" width="2" height="8" rx=".6" fill="currentColor" stroke="none" /></>,
    refresh: <><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M13 2.8v3.1H9.9" /></>,
    plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
    check: <path d="m3.4 8.3 3 3 6.2-6.6" />,
    "chevron-down": <path d="m4.5 6.2 3.5 3.6 3.5-3.6" />,
    "chevron-right": <path d="m6.2 4.5 3.6 3.5-3.6 3.5" />,
  };
  return <svg className={className} viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">{paths[name]}</svg>;
}

function NavItem({ page, current, label, icon, count, onSelect }: { page: "dashboard" | "groups" | "history" | "charts" | "settings"; current: string; label: string; icon: IconName; count?: number; onSelect: (page: "dashboard" | "groups" | "history" | "charts" | "settings") => void }) {
  return <button type="button" className={`nav-item ${current === page ? "active" : ""}`} data-page-nav={page} onClick={() => onSelect(page)}><Icon name={icon} /><span>{label}</span>{count !== undefined && <span className="count">{count}</span>}</button>;
}

function describeCodeDelivery(delivery: { type: string; timeout: number; length: number; beginning?: string }): string {
  const channel = delivery.type === "app" ? "Telegram 应用内" : delivery.type === "sms" ? "短信" : delivery.type === "call" ? "语音电话" : delivery.type;
  const window = delivery.timeout >= 60 ? `${Math.round(delivery.timeout / 60)} 分钟` : `${delivery.timeout} 秒`;
  return `${channel} · ${delivery.length} 位 · ${window}内有效${delivery.beginning ? ` · 以 ${delivery.beginning} 开头` : ""}`;
}

function Stat({ label, value, foot }: { label: string; value: string; foot: string }) {
  return <div className="stat"><div className="stat-label">{label}</div><div className="stat-value">{value}</div><div className="stat-foot">{foot}</div></div>;
}

function formatTime(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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
