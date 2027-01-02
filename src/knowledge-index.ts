import { MAX_KNOWLEDGE_CHUNKS } from "./agents/knowledge-limits.js";
import type { KnowledgeBaseListing } from "./agents/knowledge-base.js";
import { listKnowledgeBaseFiles } from "./knowledge-base-files.js";
import { extractKnowledgeText } from "./knowledge-extract.js";
import { knowledgeChunks, type KnowledgeChunk } from "./agents/knowledge-chunks.js";
import { knowledgeFileReusable, type KnowledgeIndex } from "./agents/knowledge-index.js";

export async function buildKnowledgeIndex(
  folder: string,
  previous?: KnowledgeIndex,
  options: {
    listing?: KnowledgeBaseListing;
    force?: boolean;
    extract?: typeof extractKnowledgeText;
    progress?: (done: number, total: number) => void;
  } = {},
): Promise<KnowledgeIndex> {
  const listing = options.listing ?? (await listKnowledgeBaseFiles(folder));
  if (listing.status !== "ok") throw new Error("Knowledge folder is missing");
  if (previous?.folder !== folder || options.force) previous = undefined;
  const index: KnowledgeIndex = {
    version: 1,
    folder,
    updatedAt: new Date().toISOString(),
    truncated: false,
    files: {},
    chunks: [],
  };
  const cached = new Map<string, KnowledgeChunk[]>();
  for (const chunk of previous?.chunks ?? []) {
    if (!cached.has(chunk.file)) cached.set(chunk.file, []);
    cached.get(chunk.file)!.push(chunk);
  }
  let done = 0;
  options.progress?.(done, listing.files.length);
  for (const file of listing.files) {
    const old = previous?.files[file.path];
    const same = knowledgeFileReusable(file, previous);
    let chunks: Iterable<KnowledgeChunk>;
    if (index.chunks.length === MAX_KNOWLEDGE_CHUNKS && !(same && old!.chunks === 0)) {
      index.truncated = true;
      index.files[file.path] = {
        size: file.size,
        mtimeMs: file.mtimeMs,
        type: file.type,
        status: "ok",
        chunks: 0,
        truncated: true,
      };
      options.progress?.(++done, listing.files.length);
      continue;
    }
    if (same) {
      index.files[file.path] = { ...old!, chunks: 0 };
      chunks = cached.get(file.path) ?? [];
    } else {
      const extracted = await (options.extract ?? extractKnowledgeText)(
        folder,
        file.path,
        file.type,
      );
      index.files[file.path] = {
        size: file.size,
        mtimeMs: file.mtimeMs,
        type: file.type,
        status: extracted.status,
        chunks: 0,
      };
      chunks = extracted.status === "ok" ? knowledgeChunks(extracted.text, file.path) : [];
    }
    for (const chunk of chunks) {
      if (index.chunks.length === MAX_KNOWLEDGE_CHUNKS) {
        index.truncated = true;
        index.files[file.path].truncated = true;
        break;
      }
      index.chunks.push(chunk);
      index.files[file.path].chunks++;
    }
    options.progress?.(++done, listing.files.length);
  }
  return index;
}
