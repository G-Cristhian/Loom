import { validPathString } from "./settings/settings.js";
import { StorageError, type StorageResult } from "./storage-result.js";

export const MAX_CONTEXT_FILES = 100;
export const MAX_CONTEXT_BYTES = 512_000;
export type ContextFileScope = "agent" | "project";
export type ContextFileStatus = { path: string } & ({ state: "ok"; size: number; modifiedAt: string } | { state: "missing" | "unreadable" });
export interface ContextFilesBridge {
  status(scope: ContextFileScope, id: string): Promise<StorageResult<ContextFileStatus[]>>;
}

// Shared with renderer validation without importing Node's path module.
export const validContextPath = (value: unknown): value is string => validPathString(value)
  && (value.startsWith("/") || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value));

export function validateContextFiles(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CONTEXT_FILES) throw new StorageError("invalid");
  const paths = Array.from(value);
  if (!paths.every(validContextPath) || new Set(paths).size !== paths.length) throw new StorageError("invalid");
  return paths;
}

export function normalizeContextFiles(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter(validContextPath))].slice(0, MAX_CONTEXT_FILES) : [];
}
