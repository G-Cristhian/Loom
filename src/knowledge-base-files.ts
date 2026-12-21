import fs from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { knowledgeBaseFileType, MAX_KNOWLEDGE_BASE_ENTRIES, MAX_KNOWLEDGE_BASE_FILES,
  type KnowledgeBase, type KnowledgeBaseListing } from "./agents/knowledge-base.js";
import { record } from "./agents/agent-validation.js";
import { StorageError } from "./storage-result.js";

export const MAX_KNOWLEDGE_BASE_PATH = 4096;
export function validKnowledgeBaseFolder(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KNOWLEDGE_BASE_PATH
    && !value.includes("\0") && !/^[\\/]{2}/.test(value) && isAbsolute(value);
}

export function normalizeKnowledgeBase(value: unknown): KnowledgeBase | undefined {
  const folder = record(value).folder;
  return validKnowledgeBaseFolder(folder) ? { folder } : undefined;
}

/** Enumerates metadata only. Directory streams bound memory even in a huge folder. */
export async function listKnowledgeBaseFiles(folder: string): Promise<KnowledgeBaseListing> {
  if (!validKnowledgeBaseFolder(folder)) throw new StorageError("invalid");
  // A trailing separator must not make lstat follow a symlink at the root.
  folder = resolve(folder);
  try {
    if (!(await fs.lstat(folder)).isDirectory()) return { status: "missing" };
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return { status: "missing" };
    throw error;
  }
  const result: Extract<KnowledgeBaseListing, { status: "ok" }> = { status: "ok", files: [], skipped: 0, truncated: false };
  const pending = [""];
  let visited = 0;
  while (pending.length && !result.truncated) {
    const relative = pending.pop()!;
    const directory = join(folder, relative);
    try {
      // Recheck queued directories so a replaced symlink is skipped as well.
      if (!(await fs.lstat(directory)).isDirectory()) {
        if (!relative) return { status: "missing" };
        continue;
      }
      const entries = await fs.opendir(directory);
      for await (const entry of entries) {
        visited++;
        if (!entry.name.startsWith(".")) {
          const path = relative ? `${relative}/${entry.name}` : entry.name;
          const info = await fs.lstat(join(folder, path)).catch(() => undefined);
          if (info?.isDirectory()) pending.push(path);
          else if (info?.isFile()) {
            const type = knowledgeBaseFileType(path);
            if (type) result.files.push({ path, size: info.size, type });
            else result.skipped++;
          }
        }
        if (result.files.length >= MAX_KNOWLEDGE_BASE_FILES || visited >= MAX_KNOWLEDGE_BASE_ENTRIES) {
          result.truncated = true;
          break;
        }
      }
    } catch (error) {
      // A failure at the root is shown with Retry. Unreadable subfolders are skipped.
      if (!relative) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return { status: "missing" };
        throw error;
      }
    }
  }
  result.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return result;
}
