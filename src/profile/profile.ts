import { StorageError } from "../storage-result.js";
import { fieldText, object, validSlugId } from "../text-validation.js";

export interface Profile {
  displayName?: string;
  defaultAgentId?: string;
  defaultProjectId?: string;
}
export interface SavedProfile extends Profile {
  loadFailed?: true;
}
export interface StorageUsage {
  sessions: number;
  agents: number;
  projects: number;
  teams: number;
  templates: number;
  schedules: number;
  workflows: number;
  total: number;
}
export interface ExportResult {
  canceled: boolean;
}

export function normalizeProfile(input: unknown): Profile {
  const raw = object(input);
  const profile: Profile = {};
  if (raw.displayName !== undefined) {
    const name = fieldText(raw.displayName, { kind: "text", maxLength: 100 });
    if (name) profile.displayName = name;
  }
  for (const key of ["defaultAgentId", "defaultProjectId"] as const) {
    if (raw[key] === undefined) continue;
    if (!validSlugId(raw[key])) throw new StorageError("invalid");
    profile[key] = raw[key];
  }
  return profile;
}
