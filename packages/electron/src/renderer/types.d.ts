export interface AppInfo {
  appName: string;
  version: string;
  electronVersion: string;
}

declare global {
  interface Window {
    tsSigner: {
      getAppInfo(): Promise<AppInfo>;
    };
  }
}
