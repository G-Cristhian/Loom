import { validGuardrailRules, type GuardrailRule } from "../guardrails/guardrails.js";
import { hasControlCharacters } from "../text-validation.js";

export type Theme = "auto" | "light" | "dark";
export type CliBackend = "claude" | "codex" | "gemini";
export interface BrowserAccessSettings {
  enabled: boolean;
  network: "local" | "lan";
  port: number;
  passcode?: string;
}
export const DEFAULT_BROWSER_ACCESS: BrowserAccessSettings = {
  enabled: false,
  network: "local",
  port: 3210,
};
export interface SavedSettings {
  browserAccess?: BrowserAccessSettings;
  guardrails?: GuardrailRule[];
  theme?: Theme;
  claudePath?: string;
  codexPath?: string;
  geminiPath?: string;
  loadFailed?: true;
}
export interface CliPathInfo {
  override?: string;
  overrideValid?: boolean;
  detected?: string;
}
export interface SettingsInfo {
  version: string;
  dataFolder: string;
  platform: string;
  cli: Record<CliBackend, CliPathInfo>;
}
export const isTheme = (value: unknown): value is Theme =>
  value === "auto" || value === "light" || value === "dark";
export const validPathString = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 && !hasControlCharacters(value);

export function normalizeSettings(raw: unknown): SavedSettings {
  const value =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const browser =
    value.browserAccess &&
    typeof value.browserAccess === "object" &&
    !Array.isArray(value.browserAccess)
      ? (value.browserAccess as Record<string, unknown>)
      : undefined;
  const browserAccess: BrowserAccessSettings | undefined =
    browser &&
    typeof browser.enabled === "boolean" &&
    (browser.network === "local" || browser.network === "lan") &&
    Number.isInteger(browser.port) &&
    (browser.port as number) >= 0 &&
    (browser.port as number) <= 65535
      ? {
          enabled: browser.enabled,
          network: browser.network,
          port: browser.port as number,
          ...(typeof browser.passcode === "string" && /^[A-Za-z0-9_-]{43}$/.test(browser.passcode)
            ? { passcode: browser.passcode }
            : {}),
        }
      : undefined;
  return {
    ...(browserAccess ? { browserAccess } : {}),
    ...(validGuardrailRules(value.guardrails) ? { guardrails: value.guardrails } : {}),
    ...(isTheme(value.theme) ? { theme: value.theme } : {}),
    ...(validPathString(value.claudePath) && value.claudePath
      ? { claudePath: value.claudePath }
      : {}),
    ...(validPathString(value.codexPath) && value.codexPath ? { codexPath: value.codexPath } : {}),
    ...(validPathString(value.geminiPath) && value.geminiPath
      ? { geminiPath: value.geminiPath }
      : {}),
  };
}
