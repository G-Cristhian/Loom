import type { StorageResult } from "../storage-result.js";
import type { CliBackend, SavedSettings, SettingsInfo, Theme } from "./settings.js";

export interface SettingsBridge {
  get(): Promise<StorageResult<SavedSettings>>;
  setTheme(theme: Theme): Promise<StorageResult<SavedSettings>>;
  setCliPath(backend: CliBackend, path: string): Promise<StorageResult<SavedSettings>>;
  info(): Promise<StorageResult<SettingsInfo>>;
  openDataFolder(): Promise<StorageResult<void>>;
  openReleases(): Promise<StorageResult<void>>;
}
