import type { AccountProfile } from "@ts-signer/core";
import type { AppInfo } from "../shared/app.js";
import type {
  DesktopSettings,
  WorkspaceSnapshot,
  AuthEvent,
  AuthPromptInput,
  TelegramCredentialsInput,
} from "../shared/workspace.js";

declare global {
  interface Window {
    tsSigner: {
      getAppInfo(): Promise<AppInfo>;
      getSettings(): Promise<DesktopSettings>;
      listProfiles(): Promise<AccountProfile[]>;
      createProfile(name: string): Promise<WorkspaceSnapshot>;
      selectProfile(name: string): Promise<WorkspaceSnapshot>;
      startAuth(credentials: TelegramCredentialsInput): Promise<{ authId: string }>;
      submitAuth(input: AuthPromptInput): Promise<void>;
      cancelAuth(authId: string): Promise<void>;
      onAuthEvent(listener: (event: AuthEvent) => void): () => void;
    };
  }
}
