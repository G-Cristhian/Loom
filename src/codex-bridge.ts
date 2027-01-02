import type { CodexModels } from "./codex-models-fallback.js";
import type { StorageResult } from "./storage-result.js";

export interface CodexStatus {
  installed: boolean;
  signedIn: boolean;
  method?: "chatgpt" | "apiKey";
}

export interface CodexBridge {
  models(): Promise<StorageResult<CodexModels>>;
  status(): Promise<StorageResult<CodexStatus>>;
  login(): Promise<StorageResult<void>>;
  cancelLogin(): Promise<StorageResult<void>>;
  logout(): Promise<StorageResult<void>>;
  openInstallGuide(): Promise<StorageResult<void>>;
}
