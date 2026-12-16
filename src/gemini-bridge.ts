import type { StorageResult } from "./storage-result.js";

export const GEMINI_KEY_URL = "https://aistudio.google.com";

export interface GeminiStatus { keychainAvailable: boolean; connected: boolean }

export interface GeminiBridge {
  status(): Promise<StorageResult<GeminiStatus>>;
  save(value: string): Promise<StorageResult<void>>;
  remove(): Promise<StorageResult<void>>;
  openKeyPage(): Promise<StorageResult<void>>;
}
