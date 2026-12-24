export const APP_ICON_FILES = {
  classic: "app-icon.png",
  dark: "app-icon-dark.png",
} as const;

export type AppIcon = keyof typeof APP_ICON_FILES;

export const DEFAULT_APP_ICON: AppIcon = "classic";

export function isAppIcon(value: unknown): value is AppIcon {
  return typeof value === "string" && Object.hasOwn(APP_ICON_FILES, value);
}
