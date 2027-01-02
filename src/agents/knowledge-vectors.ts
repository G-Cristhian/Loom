import type { KnowledgeChunk } from "./knowledge-chunks.js";
import type { KnowledgeIndex } from "./knowledge-index.js";

export const KNOWLEDGE_MODEL = "Xenova/all-MiniLM-L6-v2";
export const KNOWLEDGE_DTYPE = "q8";
export const KNOWLEDGE_DIMENSIONS = 384;

interface KnowledgeVectorMetadata {
  version: 1;
  model: typeof KNOWLEDGE_MODEL;
  dtype: typeof KNOWLEDGE_DTYPE;
  dimensions: typeof KNOWLEDGE_DIMENSIONS;
  folder: string;
  updatedAt: string;
  ids: string[];
}
export interface KnowledgeVectors {
  chunks: KnowledgeChunk[];
  vectors: Float32Array;
  ids: string[];
}

export function knowledgeVectorMetadata(index: KnowledgeIndex): KnowledgeVectorMetadata {
  return {
    version: 1,
    model: KNOWLEDGE_MODEL,
    dtype: KNOWLEDGE_DTYPE,
    dimensions: KNOWLEDGE_DIMENSIONS,
    folder: index.folder,
    updatedAt: new Date().toISOString(),
    ids: index.chunks.map((chunk) => chunk.id),
  };
}

export function parseKnowledgeVectorMetadata(
  value: unknown,
  index: KnowledgeIndex,
): KnowledgeVectorMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const data = value as Record<string, unknown>;
  if (
    data.version !== 1 ||
    data.model !== KNOWLEDGE_MODEL ||
    data.dtype !== KNOWLEDGE_DTYPE ||
    data.dimensions !== KNOWLEDGE_DIMENSIONS ||
    data.folder !== index.folder ||
    typeof data.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(data.updatedAt)) ||
    !Array.isArray(data.ids) ||
    data.ids.length !== index.chunks.length ||
    data.ids.some((id, row) => id !== index.chunks[row].id)
  )
    return;
  return {
    version: 1,
    model: KNOWLEDGE_MODEL,
    dtype: KNOWLEDGE_DTYPE,
    dimensions: KNOWLEDGE_DIMENSIONS,
    folder: index.folder,
    updatedAt: data.updatedAt,
    ids: index.chunks.map((chunk) => chunk.id),
  };
}
