import type { StorageResult } from "./storage-result.js";

export interface ClaudeStatus {
  installed: boolean;
  signedIn: boolean;
  tokenSaved: boolean;
}

export interface ClaudeBridge {
  folderLock(): Promise<StorageResult<{ locked: boolean }>>;
  status(): Promise<StorageResult<ClaudeStatus>>;
  login(): Promise<StorageResult<void>>;
  cancelLogin(): Promise<StorageResult<void>>;
  saveToken(token: string): Promise<StorageResult<void>>;
  removeToken(): Promise<StorageResult<void>>;
  openInstallGuide(): Promise<StorageResult<void>>;
}
