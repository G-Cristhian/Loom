import fs from "node:fs/promises";
import { constants } from "node:fs";
import { basename, isAbsolute, join, win32 } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ProjectFileStore } from "./project-files.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";
import { MAX_EDITOR_BYTES, MAX_EDITOR_ENTRIES, type EditorEntry, type EditorListing, type EditorRead, type EditorWrite } from "./projects/editor.js";

function relativePath(input: unknown, rootAllowed = false): string {
  if (rootAllowed && input === "") return "";
  if (typeof input !== "string" || !input || input.length > 4096 || /[\\\0:]/.test(input)
    || isAbsolute(input) || win32.isAbsolute(input) || input.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new StorageError("invalid");
  }
  return input;
}

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function textContent(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8192).includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return undefined; }
}

/** Validate every component, including a root that might have been replaced since realpath. */
async function walk(root: string, path: string, directory = false) {
  let target = root;
  let info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new StorageError("invalid");
  const parts = path ? path.split("/") : [];
  for (let i = 0; i < parts.length; i++) {
    target = join(target, parts[i]);
    info = await fs.lstat(target);
    if (info.isSymbolicLink() || ((directory || i < parts.length - 1) ? !info.isDirectory() : !info.isFile())) {
      throw new StorageError("invalid");
    }
  }
  // Also detect replacement of an ancestor of the canonical root.
  if (await fs.realpath(target) !== target) throw new StorageError("invalid");
  return { target, info };
}

async function snapshot(root: string, path: string) {
  const { target, info } = await walk(root, path);
  if (info.size > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
  const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat();
    if (!opened.isFile()) throw new StorageError("invalid");
    if (opened.size > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
    const checked = await walk(root, path);
    if (opened.dev !== checked.info.dev || opened.ino !== checked.info.ino) throw new StorageError("invalid");
    // A growing file can never make us read more than the limit plus one byte.
    const buffer = Buffer.alloc(MAX_EDITOR_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, Math.min(8192, buffer.length - length), null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
    const bytes = buffer.subarray(0, length);
    const content = textContent(bytes);
    if (content === undefined) return { kind: "binary" } as const;
    return { kind: "text", bytes, content, version: hash(bytes), mode: opened.mode, target } as const;
  } finally { await file.close(); }
}

export class ProjectEditorStore {
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(private readonly projects: Pick<ProjectFileStore, "list">) {}

  private async root(id: unknown) {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const project = (await this.projects.list()).find((item) => item.id === id);
    if (!project?.localPath || !isAbsolute(project.localPath)) return undefined;
    try {
      const root = await fs.realpath(project.localPath);
      if (!(await fs.stat(root)).isDirectory()) return undefined;
      return { root, project };
    } catch { return undefined; }
  }

  async list(projectId: unknown, input: unknown): Promise<EditorListing> {
    const path = relativePath(input, true);
    const context = await this.root(projectId);
    if (!context) return { kind: "unavailable" };
    const { target } = await walk(context.root, path, true);
    const pinned = new Set(context.project.contextFiles);
    const entries: EditorEntry[] = [];
    let truncated = false;
    const directory = await fs.opendir(target);
    for await (const entry of directory) {
      if (!entry.isDirectory() && !entry.isFile()) continue;
      // Omit names that cannot be represented by the portable relative-path API.
      if (/[\\\0:]/.test(entry.name)) continue;
      if (entries.length === MAX_EDITOR_ENTRIES) { truncated = true; break; }
      entries.push({ name: entry.name, kind: entry.isDirectory() ? "dir" : "file",
        pinned: entry.isFile() && pinned.has(join(target, entry.name)) });
    }
    await walk(context.root, path, true);
    entries.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "dir" ? -1 : 1)
      || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name));
    return { kind: "directory", name: basename(target), entries, truncated };
  }

  async read(projectId: unknown, input: unknown): Promise<EditorRead> {
    const path = relativePath(input);
    const context = await this.root(projectId);
    if (!context) return { kind: "unavailable" };
    const result = await snapshot(context.root, path);
    return result.kind === "text" ? { kind: "text", content: result.content, version: result.version } : result;
  }

  async write(projectId: unknown, input: unknown, content: unknown, baseVersion: unknown, force: unknown = false): Promise<EditorWrite> {
    const path = relativePath(input);
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_EDITOR_BYTES
      || typeof baseVersion !== "string" || !/^[a-f0-9]{64}$/.test(baseVersion) || typeof force !== "boolean") throw new StorageError("invalid");
    const encoded = Buffer.from(content, "utf8");
    if (textContent(encoded) === undefined) throw new StorageError("invalid");
    const context = await this.root(projectId);
    if (!context) return { kind: "unavailable" };
    const key = join(context.root, path);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async (): Promise<EditorWrite> => {
      const currentRoot = await this.root(projectId);
      if (!currentRoot || currentRoot.root !== context.root) return { kind: "unavailable" };
      const disk = await snapshot(context.root, path);
      if (disk.kind !== "text") throw new StorageError("invalid");
      if (!force && disk.version !== baseVersion) return { conflict: true, version: disk.version };
      const bom = disk.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
      const bytes = bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), encoded]) : encoded;
      if (bytes.length > MAX_EDITOR_BYTES) throw new StorageError("invalid");
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      const temporary = `${parent ? parent + "/" : ""}.loom-tmp-${randomUUID()}`;
      const tempPath = join(context.root, temporary);
      let created = false;
      try {
        await walk(context.root, path);
        const file = await fs.open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
        created = true;
        try { await file.writeFile(bytes); await file.chmod(disk.mode & 0o7777); }
        finally { await file.close(); }
        // Check again after staging so an intervening edit is not silently lost.
        const latest = await snapshot(context.root, path);
        if (latest.kind !== "text") throw new StorageError("invalid");
        if (latest.version !== disk.version) return { conflict: true, version: latest.version };
        await fs.rename(tempPath, disk.target);
        created = false;
        return { ok: true, version: hash(bytes) };
      } finally { if (created) await fs.unlink(tempPath); }
    });
    this.queues.set(key, operation);
    try { return await operation; }
    finally { if (this.queues.get(key) === operation) this.queues.delete(key); }
  }
}
