import type { GuardrailRule } from "../guardrails/guardrails.js";
import type { StorageResult } from "../storage-result.js";
import type { CliBackend, SavedSettings, SettingsInfo, Theme } from "./settings.js";

export interface SettingsBridge {
  get(): Promise<StorageResult<SavedSettings>>;
  setGuardrails(rules: GuardrailRule[]): Promise<StorageResult<SavedSettings>>;
  setTheme(theme: Theme): Promise<StorageResult<SavedSettings>>;
  chooseCliPath(backend: CliBackend): Promise<StorageResult<SavedSettings>>;
  resetCliPath(backend: CliBackend): Promise<StorageResult<SavedSettings>>;
  info(): Promise<StorageResult<SettingsInfo>>;
  openDataFolder(): Promise<StorageResult<void>>;
  openReleases(): Promise<StorageResult<void>>;
}
