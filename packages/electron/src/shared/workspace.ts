import type { AccountProfile } from "@ts-signer/core";

export type DesktopSettings = {
  baseWorkdir: string;
  activeProfile: string;
  activeWorkdir: string;
};

export type WorkspaceSnapshot = {
  baseWorkdir: string;
  activeProfile: string;
  activeWorkdir: string;
  profiles: AccountProfile[];
};
