import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { extractText } from "unpdf";
import mammoth from "mammoth";
import type { KnowledgeBaseFileType } from "./agents/knowledge-base.js";
import type { KnowledgeFileStatus } from "./agents/knowledge-index.js";
import { readBounded } from "./bounded-file-reader.js";

import { MAX_KNOWLEDGE_FILE_BYTES } from "./agents/knowledge-limits.js";
type ExtractedKnowledge =
  { status: "ok"; text: string } | { status: Exclude<KnowledgeFileStatus, "ok"> };
export function normalizeKnowledgeText(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function extractKnowledgeText(
  folder: string,
  relative: string,
  type: KnowledgeBaseFileType,
): Promise<ExtractedKnowledge> {
  try {
    if (
      relative.split("/").some((part) => !part || part === ".." || part.startsWith(".")) ||
      relative.includes("\\")
    )
      return { status: "error" };
    let path = resolve(folder);
    if (!(await fs.lstat(path)).isDirectory()) return { status: "error" };
    const parts = relative.split("/");
    for (const part of parts.slice(0, -1)) {
      path = join(path, part);
      if (!(await fs.lstat(path)).isDirectory()) return { status: "error" };
    }
    path = join(path, parts.at(-1)!);
    const info = await fs.lstat(path);
    if (!info.isFile()) return { status: "error" };
    if (info.size > MAX_KNOWLEDGE_FILE_BYTES) return { status: "tooLarge" };
    const file = await fs.open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let buffer: Buffer;
    try {
      const opened = await file.stat();
      if (!opened.isFile()) return { status: "error" };
      if (opened.size > MAX_KNOWLEDGE_FILE_BYTES) return { status: "tooLarge" };
      buffer = await readBounded(file, MAX_KNOWLEDGE_FILE_BYTES + 1, opened.size);
      if (buffer.length > MAX_KNOWLEDGE_FILE_BYTES) return { status: "tooLarge" };
    } finally {
      await file.close();
    }
    const raw =
      type === "pdf"
        ? (await extractText(new Uint8Array(buffer), { mergePages: true })).text
        : type === "docx"
          ? (await mammoth.extractRawText({ buffer })).value
          : buffer.toString("utf8");
    const text = normalizeKnowledgeText(raw);
    return text ? { status: "ok", text } : { status: "noText" };
  } catch {
    return { status: "error" };
  }
}
