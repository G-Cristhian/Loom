import type { StorageResult } from "../storage-result.js";

export const MAX_EDITOR_BYTES = 2 * 1024 * 1024;
export const MAX_EDITOR_ENTRIES = 5_000;
type EditorUnavailable = { kind: "unavailable" };
export type EditorEntry = { name: string; kind: "dir" | "file"; pinned: boolean };
export type EditorDirectory = {
  kind: "directory";
  name: string;
  entries: EditorEntry[];
  truncated: boolean;
};
export type EditorListing = EditorDirectory | EditorUnavailable;
export type EditorRead =
  | { kind: "text"; content: string; version: string; writable: boolean }
  | { kind: "binary" }
  | { kind: "tooLarge" }
  | EditorUnavailable;
export type EditorWrite =
  | { ok: true; version: string }
  | { conflict: true; version: string }
  | { kind: "notEditable" }
  | EditorUnavailable;

export interface EditorBridge {
  list(projectId: string, dir: string): Promise<StorageResult<EditorListing>>;
  read(projectId: string, path: string): Promise<StorageResult<EditorRead>>;
  write(
    projectId: string,
    path: string,
    content: string,
    baseVersion: string,
    force?: boolean,
  ): Promise<StorageResult<EditorWrite>>;
}
