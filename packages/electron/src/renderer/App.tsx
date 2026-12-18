import { useEffect, useState } from "react";
import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type { DesktopSettings } from "../shared/workspace.js";

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo>();
  const [settings, setSettings] = useState<DesktopSettings>();
  const [profiles, setProfiles] = useState<AccountProfile[]>([]);
  const [error, setError] = useState<string>();
  const [newProfileName, setNewProfileName] = useState("");

  useEffect(() => {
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
