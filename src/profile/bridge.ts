import type { StorageResult } from "../storage-result.js";
import type { ExportResult, Profile, SavedProfile, StorageUsage } from "./profile.js";

export interface ProfileBridge {
  get(): Promise<StorageResult<SavedProfile>>;
  save(changes: Profile): Promise<StorageResult<SavedProfile>>;
  storage(): Promise<StorageResult<StorageUsage>>;
  export(): Promise<StorageResult<ExportResult>>;
}
