import { validGuardrailRules, type GuardrailRule } from "../guardrails/guardrails.js";
import { hasControlCharacters } from "../text-validation.js";

export type Theme = "auto" | "light" | "dark";
export type CliBackend = "claude" | "codex" | "gemini";
export interface SavedSettings { guardrails?: GuardrailRule[]; theme?: Theme; claudePath?: string; codexPath?: string; geminiPath?: string; loadFailed?: true }
export interface CliPathInfo { override?: string; overrideValid?: boolean; detected?: string }
export interface SettingsInfo {
  version: string; dataFolder: string; platform: string;
  cli: Record<CliBackend, CliPathInfo>;
}
export const isTheme = (value: unknown): value is Theme => value === "auto" || value === "light" || value === "dark";
export const validPathString = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 && !hasControlCharacters(value);

export function normalizeSettings(raw: unknown): SavedSettings {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    ...(validGuardrailRules(value.guardrails) ? { guardrails: value.guardrails } : {}),
    ...(isTheme(value.theme) ? { theme: value.theme } : {}),
    ...(validPathString(value.claudePath) && value.claudePath ? { claudePath: value.claudePath } : {}),
    ...(validPathString(value.codexPath) && value.codexPath ? { codexPath: value.codexPath } : {}),
    ...(validPathString(value.geminiPath) && value.geminiPath ? { geminiPath: value.geminiPath } : {}),
  };
}
