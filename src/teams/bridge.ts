import type { StorageResult } from "../storage-result.js";
import type { TeamInput, SavedTeam } from "./team.js";

export interface TeamBridge {
  list(): Promise<StorageResult<SavedTeam[]>>;
  create(input: TeamInput): Promise<StorageResult<SavedTeam>>;
  update(id: string, input: TeamInput): Promise<StorageResult<SavedTeam>>;
  delete(id: string): Promise<StorageResult<void>>;
}
