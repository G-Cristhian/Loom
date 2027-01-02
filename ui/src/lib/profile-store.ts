import type {
  Profile,
  SavedProfile,
  StorageUsage,
  ExportResult,
} from "../../../src/profile/profile";
import { request } from "./bridge-request";

export const getProfile = (): Promise<SavedProfile> => request(() => window.loom.profile.get());
export const saveProfile = (changes: Profile): Promise<SavedProfile> =>
  request(() => window.loom.profile.save(changes));
export const getStorageUsage = (): Promise<StorageUsage> =>
  request(() => window.loom.profile.storage());
export const exportData = (): Promise<ExportResult> => request(() => window.loom.profile.export());
