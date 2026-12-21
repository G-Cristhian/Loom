import { listKnowledgeBaseFiles } from "./knowledge-base-files.js";
import { extractKnowledgeText } from "./knowledge-extract.js";
import { knowledgeChunks, MAX_KNOWLEDGE_CHUNKS, type KnowledgeChunk } from "./agents/knowledge-chunks.js";
import type { KnowledgeIndex } from "./agents/knowledge-index.js";

/** Plain worker logic, with injectable extraction for incremental tests. */
export async function buildKnowledgeIndex(folder: string, previous?: KnowledgeIndex, options: {
  force?: boolean; extract?: typeof extractKnowledgeText; progress?: (done: number, total: number) => void;
} = {}): Promise<KnowledgeIndex> {
  const listing = await listKnowledgeBaseFiles(folder);
  if (listing.status !== "ok") throw new Error("Knowledge folder is missing");
  if (previous?.folder !== folder || options.force) previous = undefined;
  const index: KnowledgeIndex = { version: 1, folder, updatedAt: new Date().toISOString(), truncated: false, files: {}, chunks: [] };
  const cached = new Map<string, KnowledgeChunk[]>();
  for (const chunk of previous?.chunks ?? []) {
    if (!cached.has(chunk.file)) cached.set(chunk.file, []);
    cached.get(chunk.file)!.push(chunk);
  }
  let done = 0;
  options.progress?.(done, listing.files.length);
  for (const file of listing.files) {
    const old = previous?.files[file.path];
    const same = old && old.size === file.size && old.mtimeMs === file.mtimeMs && old.type === file.type;
    let chunks: Iterable<KnowledgeChunk>;
    if (same) {
      index.files[file.path] = { ...old, chunks: 0 };
      chunks = cached.get(file.path) ?? [];
      // An incremental run cannot recover text omitted by an earlier cap without
      // rereading unchanged files. Keep the warning until a full reindex.
      if (previous!.truncated) index.truncated = true;
    } else {
      const extracted = await (options.extract ?? extractKnowledgeText)(folder, file.path, file.type);
      index.files[file.path] = { size: file.size, mtimeMs: file.mtimeMs, type: file.type, status: extracted.status, chunks: 0 };
      chunks = extracted.status === "ok" ? knowledgeChunks(extracted.text, file.path) : [];
    }
    for (const chunk of chunks) {
      if (index.chunks.length === MAX_KNOWLEDGE_CHUNKS) { index.truncated = true; break; }
      index.chunks.push(chunk);
      index.files[file.path].chunks++;
    }
    options.progress?.(++done, listing.files.length);
  }
  return index;
}
