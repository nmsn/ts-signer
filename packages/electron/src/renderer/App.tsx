import { useEffect, useState } from "react";
import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { DesktopSettings } from "../shared/workspace.js";
import type { AuthEvent, AuthPromptEvent } from "../shared/workspace.js";

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo>();
  const [settings, setSettings] = useState<DesktopSettings>();
  const [profiles, setProfiles] = useState<AccountProfile[]>([]);
  const [error, setError] = useState<string>();
  const [newProfileName, setNewProfileName] = useState("");
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [authId, setAuthId] = useState<string>();
  const [authPrompt, setAuthPrompt] = useState<AuthPromptEvent>();
  const [authStatus, setAuthStatus] = useState<string>();

  useEffect(() => {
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
    return unsubscribeAuth;
  }, []);

  async function changeProfile(name: string) {
    try {
      const snapshot = await window.tsSigner.selectProfile(name);
      setSettings({
        baseWorkdir: snapshot.baseWorkdir,
        activeProfile: snapshot.activeProfile,
        activeWorkdir: snapshot.activeWorkdir,
      });
      setProfiles(snapshot.profiles);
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
      setNewProfileName("");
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
    </main>
  );
}
