import { hasControlCharacters } from "../text-validation.js";

export type Theme = "auto" | "light" | "dark";
export type CliBackend = "claude" | "codex";
export interface Settings { theme: Theme; claudePath?: string; codexPath?: string }
export interface SavedSettings extends Settings { themeSaved: boolean }
export interface SettingsInfo {
  version: string; dataFolder: string; platform: string;
  detected: { claude?: string; codex?: string };
}
export const isTheme = (value: unknown): value is Theme => value === "auto" || value === "light" || value === "dark";
export const validPathString = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 && !hasControlCharacters(value);

export function normalizeSettings(raw: unknown): SavedSettings {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    theme: isTheme(value.theme) ? value.theme : "light",
    themeSaved: isTheme(value.theme),
    ...(validPathString(value.claudePath) && value.claudePath ? { claudePath: value.claudePath } : {}),
    ...(validPathString(value.codexPath) && value.codexPath ? { codexPath: value.codexPath } : {}),
  };
}
