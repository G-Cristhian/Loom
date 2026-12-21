export interface KnowledgeBase { folder: string }
export type KnowledgeBaseFileType = "txt" | "md" | "pdf" | "docx";
export interface KnowledgeBaseFile { path: string; size: number; mtimeMs: number; type: KnowledgeBaseFileType; status?: import("./knowledge-index.js").KnowledgeFileStatus }
export type KnowledgeBaseListing = { status: "missing" }
  | { status: "ok"; files: KnowledgeBaseFile[]; skipped: number; truncated: boolean };

export { MAX_KNOWLEDGE_BASE_FILES } from "./knowledge-limits.js";
export const MAX_KNOWLEDGE_BASE_ENTRIES = 20_000;

/** Relative paths use forward slashes on every platform. */
export function knowledgeBaseFileType(path: string): KnowledgeBaseFileType | undefined {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return ["txt", "md", "pdf", "docx"].includes(extension) && path.includes(".")
    ? extension as KnowledgeBaseFileType : undefined;
}
