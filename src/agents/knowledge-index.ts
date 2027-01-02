import { MAX_KNOWLEDGE_CHUNKS, CHUNK_SIZE, MAX_KNOWLEDGE_BASE_FILES } from "./knowledge-limits.js";
import {
  knowledgeBaseFileType,
  type KnowledgeBaseListing,
  type KnowledgeBaseFile,
  type KnowledgeBaseFileType,
} from "./knowledge-base.js";
import type { KnowledgeChunk } from "./knowledge-chunks.js";

export type KnowledgeFileStatus = "ok" | "noText" | "tooLarge" | "error";
export interface KnowledgeFileEntry {
  size: number;
  mtimeMs: number;
  type: KnowledgeBaseFileType;
  status: KnowledgeFileStatus;
  chunks: number;
  truncated?: true;
}
export interface KnowledgeIndex {
  version: 1;
  folder: string;
  updatedAt: string;
  truncated: boolean;
  files: Record<string, KnowledgeFileEntry>;
  chunks: KnowledgeChunk[];
}
export type KnowledgeEmbedError = "download" | "unavailable" | "save";
export type KnowledgeBaseStatus =
  | { state: "none" | "notIndexed" | "failed" }
  | {
      state: "indexing";
      phase: "reading" | "model" | "embedding";
      done: number;
      total: number;
      downloading?: boolean;
    }
  | (({ state: "chunked"; embedError?: KnowledgeEmbedError } | { state: "indexed" }) & {
      files: number;
      chunks: number;
      updatedAt: string;
      truncated: boolean;
      noText: number;
      tooLarge: number;
      error: number;
    });
export type KnowledgeBaseEvent = KnowledgeBaseStatus & { agentId: string };

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

export function parseKnowledgeIndex(value: unknown): KnowledgeIndex | undefined {
  if (
    !object(value) ||
    value.version !== 1 ||
    typeof value.folder !== "string" ||
    !value.folder ||
    typeof value.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(value.updatedAt)) ||
    typeof value.truncated !== "boolean" ||
    !object(value.files) ||
    Object.keys(value.files).length > MAX_KNOWLEDGE_BASE_FILES ||
    !Array.isArray(value.chunks) ||
    value.chunks.length > MAX_KNOWLEDGE_CHUNKS
  )
    return;
  const counts = new Map<string, number>();
  for (const [path, entry] of Object.entries(value.files)) {
    if (
      path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => !part || part === "..") ||
      !object(entry) ||
      !knowledgeBaseFileType(path) ||
      knowledgeBaseFileType(path) !== entry.type ||
      !count(entry.size) ||
      typeof entry.mtimeMs !== "number" ||
      !Number.isFinite(entry.mtimeMs) ||
      !["ok", "noText", "tooLarge", "error"].includes(entry.status as string) ||
      !count(entry.chunks) ||
      (entry.status !== "ok" && (entry.chunks !== 0 || entry.truncated !== undefined)) ||
      (entry.truncated !== undefined && entry.truncated !== true)
    )
      return;
    counts.set(path, 0);
  }
  for (const chunk of value.chunks) {
    if (
      !object(chunk) ||
      typeof chunk.file !== "string" ||
      !counts.has(chunk.file) ||
      chunk.index !== counts.get(chunk.file) ||
      typeof chunk.id !== "string" ||
      !/^[a-f0-9]{32}$/.test(chunk.id) ||
      typeof chunk.text !== "string" ||
      !chunk.text.trim() ||
      chunk.text.length > CHUNK_SIZE
    )
      return;
    counts.set(chunk.file, counts.get(chunk.file)! + 1);
  }
  if (
    Object.entries(value.files).some(
      ([path, entry]) => (entry as KnowledgeFileEntry).chunks !== counts.get(path),
    )
  )
    return;
  return value as unknown as KnowledgeIndex;
}

export function knowledgeIndexStatus(
  index: KnowledgeIndex,
  indexed = false,
  embedError?: KnowledgeEmbedError,
): KnowledgeBaseStatus {
  const entries = Object.values(index.files);
  return {
    ...(indexed
      ? { state: "indexed" as const }
      : { state: "chunked" as const, ...(embedError ? { embedError } : {}) }),
    files: entries.length,
    chunks: index.chunks.length,
    updatedAt: index.updatedAt,
    truncated: index.truncated,
    noText: entries.filter((file) => file.status === "noText").length,
    tooLarge: entries.filter((file) => file.status === "tooLarge").length,
    error: entries.filter((file) => file.status === "error").length,
  };
}

export function knowledgeFileUnchanged(
  file: KnowledgeBaseFile,
  old?: KnowledgeFileEntry,
): old is KnowledgeFileEntry {
  return !!old && old.size === file.size && old.mtimeMs === file.mtimeMs && old.type === file.type;
}

export function knowledgeFileReusable(file: KnowledgeBaseFile, previous?: KnowledgeIndex): boolean {
  const old = previous?.files[file.path];
  return knowledgeFileUnchanged(file, old) && old.status !== "error" && !old.truncated;
}

export function knowledgeIndexChanged(
  folder: string,
  listing: KnowledgeBaseListing,
  previous?: KnowledgeIndex,
): boolean {
  if (!previous || previous.folder !== folder || listing.status !== "ok") return true;
  return (
    Object.keys(previous.files).length !== listing.files.length ||
    listing.files.some((file) => {
      const old = previous.files[file.path];
      return !knowledgeFileUnchanged(file, old) || old.status === "error";
    })
  );
}
