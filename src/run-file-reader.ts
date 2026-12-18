import fs from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { join } from "node:path";
import { readBounded } from "./bounded-file-reader.js";
import { TEMP_PREFIX } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";

export const MAX_RUNS_BYTES = 10 * 1024 * 1024;
export const MAX_RUNS_KEPT = 200;
const decoder = new TextDecoder("utf-8", { fatal: true });

export async function runFiles(directory: string, accept = (name: string) => name.endsWith(".json") && !name.startsWith(TEMP_PREFIX)) {
  return (await fs.readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && accept(entry.name))
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Spend the read budget newest first, including bytes from invalid files. */
export async function readRunFiles<T extends { id: string; startedAt: string }>(directory: string, options: {
  stat: (path: string) => Promise<Stats | undefined>;
  normalize: (input: unknown) => T;
  maxFileBytes: number;
  maxBytes: number;
  accept?: (name: string) => boolean;
  maxFiles?: number;
}): Promise<{ name: string; run: T }[]> {
  const info = await options.stat(directory);
  if (!info) return [];
  if (!info.isDirectory()) throw new StorageError("storage");
  const entries = (await runFiles(directory, options.accept)).slice(0, options.maxFiles);
  const runs: { name: string; run: T }[] = [];
  let remaining = options.maxBytes;
  for (const entry of entries) {
    if (remaining <= 1) break;
    try {
      const path = join(directory, entry.name);
      const info = await options.stat(path);
      if (!info?.isFile() || info.size > options.maxFileBytes || info.size >= remaining) continue;
      const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const current = await file.stat();
        if (!current.isFile()) continue;
        const limit = Math.min(options.maxFileBytes, remaining - 1);
        const bytes = await readBounded(file, limit, current.size);
        remaining -= bytes.length;
        if (bytes.length > limit) continue;
        runs.push({ name: entry.name, run: options.normalize(JSON.parse(decoder.decode(bytes))) });
      } finally { await file.close(); }
    } catch { /* Unreadable or invalid run files do not hide the rest of the history. */ }
  }
  const seen = new Set<string>();
  return runs.sort((a, b) => b.run.startedAt.localeCompare(a.run.startedAt) || a.run.id.localeCompare(b.run.id))
    .filter(({ run }) => {
      if (seen.has(run.id)) return false;
      seen.add(run.id);
      return true;
    });
}
