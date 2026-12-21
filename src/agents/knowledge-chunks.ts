import { createHash } from "node:crypto";

import { CHUNK_SIZE } from "./knowledge-limits.js";
export { MAX_KNOWLEDGE_CHUNKS, CHUNK_SIZE } from "./knowledge-limits.js";
const CHUNK_BOUNDARY_WINDOW = 100;
export const CHUNK_OVERLAP = 50;
export interface KnowledgeChunk { id: string; file: string; index: number; text: string }

function safeBoundary(text: string, offset: number): number {
  return offset > 0 && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset] ?? "")
    ? offset - 1 : offset;
}

/** Keep the original slices so overlap is preserved, including spaces and line breaks. */
export function* knowledgeChunks(text: string, file: string): Generator<KnowledgeChunk> {
  let start = 0, index = 0;
  while (start < text.length) {
    let end = safeBoundary(text, Math.min(start + CHUNK_SIZE, text.length));
    if (end < text.length) {
      const from = Math.max(start, end - CHUNK_BOUNDARY_WINDOW);
      const tail = text.slice(from, end);
      const paragraph = tail.lastIndexOf("\n\n");
      const sentence = [...tail.matchAll(/[.!?]["')\]]*(?=\s)/g)].at(-1);
      const whitespace = [...tail.matchAll(/\s+/g)].at(-1);
      if (paragraph >= 0) end = from + paragraph + 2;
      else if (sentence) end = from + sentence.index + sentence[0].length;
      else if (whitespace) end = from + whitespace.index + whitespace[0].length;
      end = safeBoundary(text, end);
    }
    const chunk = text.slice(start, end);
    if (chunk.trim()) yield { id: createHash("sha256").update(chunk).digest("hex").slice(0, 32), file, index: index++, text: chunk };
    if (end === text.length) break;
    start = safeBoundary(text, end - CHUNK_OVERLAP);
  }
}
