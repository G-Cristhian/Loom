import fs from "node:fs/promises";
import { constants } from "node:fs";
import { MAX_CONTEXT_BYTES, validateContextFiles, validContextPath, type ContextFileStatus } from "./context-files.js";
import { S } from "./strings.js";

export async function contextFileStatus(input: unknown): Promise<ContextFileStatus[]> {
  return Promise.all(validateContextFiles(input).map(async (path) => {
    try {
      const info = await fs.stat(path);
      return info.isFile() ? { path, found: true, size: info.size } : { path, found: false };
    } catch { return { path, found: false }; }
  }));
}

export async function addRegularContextFiles(current: string[], selected: string[]): Promise<string[]> {
  const paths = new Set(current);
  for (const path of selected) {
    if (validContextPath(path) && (await fs.stat(path).catch(() => undefined))?.isFile()) paths.add(path);
  }
  return validateContextFiles([...paths]);
}

function escapePath(path: string): string {
  return path.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Read bounded snapshots, checking file type before opening and again on the open handle. */
export async function readContextFiles(paths: string[]): Promise<{ prefix: string; notices: string[] }> {
  const blocks: string[] = [];
  const notices: string[] = [];
  let total = 0;
  for (const path of paths) {
    const label = path.length > 900 ? path.slice(0, 897) + "..." : path;
    let file: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      if (!(await fs.stat(path)).isFile()) { notices.push(S.contextFiles.skippedUnreadable(label)); continue; }
      // O_NONBLOCK also prevents a replacement FIFO from hanging between stat and open.
      file = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      if (!(await file.stat()).isFile()) { notices.push(S.contextFiles.skippedUnreadable(label)); continue; }
      const buffer = Buffer.alloc(MAX_CONTEXT_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, Math.min(8192, buffer.length - length), null);
        if (!bytesRead) break;
        length += bytesRead;
        if (buffer.subarray(0, Math.min(length, 8192)).includes(0)) break;
      }
      if (buffer.subarray(0, Math.min(length, 8192)).includes(0)) { notices.push(S.contextFiles.skippedBinary(label)); continue; }
      const content = buffer.subarray(0, length).toString("utf8");
      const size = Buffer.byteLength(content, "utf8");
      if (total + size > MAX_CONTEXT_BYTES) { notices.push(S.contextFiles.skippedLimit(label)); continue; }
      total += size;
      blocks.push(`<context_file path="${escapePath(path)}">\n${content}\n</context_file>`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      notices.push(code === "ENOENT" || code === "ENOTDIR" ? S.contextFiles.skippedMissing(label) : S.contextFiles.skippedUnreadable(label));
    } finally { await file?.close().catch(() => {}); }
  }
  return { prefix: blocks.length ? blocks.join("\n\n") + "\n\n" : "", notices };
}
