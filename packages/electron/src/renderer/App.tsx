import { useEffect, useState } from "react";
import type { AppInfo } from "./types.js";

export function App() {
  const [appInfo, setAppInfo] = useState<AppInfo>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    window.tsSigner
      .getAppInfo()
      .then(setAppInfo)
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      });
  }, []);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">ts</div>
        <div>
          <div className="brand-name">ts-signer</div>
          <div className="brand-subtitle">Telegram 签到管理</div>
        </div>
      </header>
      <section className="welcome">
        <span className="eyebrow">DESKTOP</span>
        <h1>签到管理，从这里开始。</h1>
        <p>Electron 主进程与安全的 preload 通道已就绪。</p>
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
