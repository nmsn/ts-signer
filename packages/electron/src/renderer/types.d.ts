import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type {
  DesktopSettings,
  WorkspaceSnapshot,
} from "../shared/workspace.js";

declare global {
  interface Window {
    tsSigner: {
      getAppInfo(): Promise<AppInfo>;
      getSettings(): Promise<DesktopSettings>;
      listProfiles(): Promise<AccountProfile[]>;
      selectProfile(name: string): Promise<WorkspaceSnapshot>;
    };
  }
}
