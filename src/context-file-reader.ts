import fs from "node:fs/promises";
import { constants } from "node:fs";
import { MAX_CONTEXT_BYTES, validContextPath, type ContextFileStatus } from "./context-files.js";
import { S } from "./strings.js";

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function withFileTimeout<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(controller.signal.reason); }, 5_000);
  });
  try { return await Promise.race([operation(controller.signal), timeout]); }
  finally { clearTimeout(timer!); }
}

export async function contextFileStatus(paths: string[]): Promise<ContextFileStatus[]> {
  const statuses: ContextFileStatus[] = new Array(paths.length);
  let next = 0;
  async function worker() {
    while (next < paths.length) {
      const index = next++;
      const path = paths[index];
      if (path.startsWith("\\\\")) { statuses[index] = { path, state: "unreadable" }; continue; }
      try {
        const info = await withFileTimeout(() => fs.stat(path));
        statuses[index] = info.isFile() ? { path, state: "ok", size: info.size } : { path, state: "unreadable" };
      } catch (error) { statuses[index] = { path, state: missing(error) ? "missing" : "unreadable" }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, paths.length) }, worker));
  return statuses;
}

export async function addRegularContextFiles(current: string[], selected: string[]): Promise<string[]> {
  const paths = new Set(current);
  for (const path of selected) {
    if (validContextPath(path) && (await fs.stat(path).catch(() => undefined))?.isFile()) paths.add(path);
  }
  return [...paths];
}

function escapePath(path: string): string {
  return path.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Read a bounded snapshot, checking type before opening and again on the handle. */
async function readSnapshot(path: string, remaining: number, signal: AbortSignal): Promise<Buffer | "unreadable" | "limit"> {
  const info = await fs.stat(path);
  signal.throwIfAborted();
  if (!info.isFile()) return "unreadable";
  if (info.size > remaining) return "limit";
  // O_NONBLOCK also prevents a replacement FIFO from hanging between stat and open.
  const file = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let closed = false;
  // Closing a handle on a stuck mount must not delay the next file.
  const close = () => {
    if (!closed) { closed = true; void file.close().catch(() => {}); }
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    const opened = await file.stat();
    signal.throwIfAborted();
    if (!opened.isFile()) return "unreadable";
    if (opened.size > remaining) return "limit";
    const buffer = Buffer.alloc(remaining + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, Math.min(8192, buffer.length - length), null);
      signal.throwIfAborted();
      if (!bytesRead) break;
      length += bytesRead;
    }
    return buffer.subarray(0, length);
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

export async function readContextFiles(paths: string[]): Promise<{ prefix: string; notices: string[] }> {
  const blocks: string[] = [];
  const notices: string[] = [];
  let total = 0;
  for (const path of paths) {
    const label = path.length > 900 ? path.slice(0, 897) + "..." : path;
    try {
      const content = await withFileTimeout((signal) => readSnapshot(path, MAX_CONTEXT_BYTES - total, signal));
      if (content === "unreadable") { notices.push(S.contextFiles.skippedUnreadable(label)); continue; }
      if (content === "limit" || content.length > MAX_CONTEXT_BYTES - total) { notices.push(S.contextFiles.skippedLimit(label)); continue; }
      if (content.subarray(0, 8192).includes(0)) { notices.push(S.contextFiles.skippedBinary(label)); continue; }
      total += content.length;
      blocks.push(`<context_file path="${escapePath(path)}">\n${content.toString("utf8")}\n</context_file>`);
    } catch (error) {
      notices.push(missing(error) ? S.contextFiles.skippedMissing(label) : S.contextFiles.skippedUnreadable(label));
    }
  }
  return { prefix: blocks.length ? blocks.join("\n\n") + "\n\n" : "", notices };
}
