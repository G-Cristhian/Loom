import fs from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, isAbsolute, join, win32 } from "node:path";
import { isUtf8 } from "node:buffer";
import { looksBinary, readBounded } from "./bounded-file-reader.js";
import { createHash, randomUUID } from "node:crypto";
import type { ProjectFileStore } from "./project-files.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";
import { MAX_EDITOR_BYTES, MAX_EDITOR_ENTRIES, type EditorEntry, type EditorListing, type EditorRead, type EditorWrite } from "./projects/editor.js";

const DISALLOWED_NAME = /[\\\0:]/;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
// Unlike TEMP_PREFIX, these temporary files live in the user's project, not Loom's data folder.
const EDITOR_TEMP_PREFIX = ".loom-tmp-";

function relativePath(input: unknown, rootAllowed = false): string {
  if (rootAllowed && input === "") return "";
  if (typeof input !== "string" || !input || input.length > 4096 || DISALLOWED_NAME.test(input)
    || isAbsolute(input) || win32.isAbsolute(input) || input.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new StorageError("invalid");
  }
  return input;
}

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const writable = (target: string) => fs.access(target, constants.W_OK).then(() => true, () => false);
const targetGone = (error: unknown) => ["ENOENT", "ENOTDIR", "ELOOP", "EISDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");
const sameIdentity = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino;

/** Validate every component, including a root that might have been replaced since realpath. */
async function walk(root: string, path: string, directory = false) {
  let target = root;
  let info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new StorageError("invalid");
  let parent = info;
  const parts = path ? path.split("/") : [];
  for (let i = 0; i < parts.length; i++) {
    parent = info;
    target = join(target, parts[i]);
    info = await fs.lstat(target);
    if (info.isSymbolicLink() || ((directory || i < parts.length - 1) ? !info.isDirectory() : !info.isFile())) {
      throw new StorageError("invalid");
    }
  }
  // Also detect replacement of an ancestor of the canonical root.
  if (await fs.realpath(target) !== target) throw new StorageError("invalid");
  return { target, info, parent };
}

async function snapshot(root: string, path: string) {
  const { target, info, parent } = await walk(root, path);
  if (info.size > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
  const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat();
    if (!opened.isFile()) throw new StorageError("invalid");
    if (opened.size > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
    const checked = await walk(root, path);
    if (!sameIdentity(opened, checked.info) || !sameIdentity(parent, checked.parent)) throw new StorageError("invalid");
    const bytes = await readBounded(file, MAX_EDITOR_BYTES, opened.size);
    if (bytes.length > MAX_EDITOR_BYTES) return { kind: "tooLarge" } as const;
    if (looksBinary(bytes) || !isUtf8(bytes)) return { kind: "binary" } as const;
    return { kind: "text", bytes, version: hash(bytes), mode: opened.mode, target, parent } as const;
  } finally { await file.close(); }
}

async function editableSnapshot(root: string, path: string) {
  try {
    const result = await snapshot(root, path);
    if (result.kind !== "text" || !await writable(result.target)) return undefined;
    return result;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (targetGone(error) || code === "EACCES" || code === "EPERM"
      || (error instanceof StorageError && error.code === "invalid")) return undefined;
    throw error;
  }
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
    const resolved = await Promise.all(context.project.contextFiles.map((file) => fs.realpath(file).catch(() => undefined)));
    const pinned = new Set(resolved.filter((file) => file !== undefined));
    const entries: EditorEntry[] = [];
    let truncated = false;
    const directory = await fs.opendir(target);
    for await (const entry of directory) {
      if (!entry.isDirectory() && !entry.isFile()) continue;
      // Omit names that cannot be represented by the portable relative-path API.
      if (DISALLOWED_NAME.test(entry.name)) continue;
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
    if (result.kind !== "text") return result;
    return { kind: "text", content: new TextDecoder("utf-8", { fatal: true }).decode(result.bytes),
      version: result.version, writable: await writable(result.target) };
  }

  async write(projectId: unknown, input: unknown, content: unknown, baseVersion: unknown, force: unknown = false): Promise<EditorWrite> {
    const path = relativePath(input);
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_EDITOR_BYTES
      || typeof baseVersion !== "string" || !/^[a-f0-9]{64}$/.test(baseVersion) || typeof force !== "boolean") throw new StorageError("invalid");
    const encoded = Buffer.from(content, "utf8");
    if (looksBinary(encoded)) throw new StorageError("invalid");
    if (!validSlugId(projectId)) throw new StorageError("invalid");
    const key = JSON.stringify([projectId, path]);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async (): Promise<EditorWrite> => {
      const context = await this.root(projectId);
      if (!context) return { kind: "unavailable" };
      const disk = await editableSnapshot(context.root, path);
      if (!disk) return { kind: "notEditable" };
      if (!force && disk.version !== baseVersion) return { conflict: true, version: disk.version };
      const bom = disk.bytes.subarray(0, BOM.length).equals(BOM);
      const bytes = bom ? Buffer.concat([BOM, encoded]) : encoded;
      if (bytes.length > MAX_EDITOR_BYTES) throw new StorageError("invalid");
      const tempPath = join(dirname(disk.target), EDITOR_TEMP_PREFIX + randomUUID());
      let created = false;
      try {
        const file = await fs.open(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
        created = true;
        try { await file.writeFile(bytes); await file.chmod(disk.mode & 0o7777); }
        finally { await file.close(); }
        // Check again after staging so an intervening edit is not silently lost.
        const latest = await editableSnapshot(context.root, path);
        if (!latest || !sameIdentity(latest.parent, disk.parent)) return { kind: "notEditable" };
        if (latest.version !== disk.version) return { conflict: true, version: latest.version };
        const parent = await fs.lstat(dirname(disk.target));
        if (!parent.isDirectory() || !sameIdentity(parent, disk.parent)) return { kind: "notEditable" };
        // Node's path APIs cannot close the small window between this check and rename.
        await fs.rename(tempPath, disk.target);
        created = false;
        return { ok: true, version: hash(bytes) };
      } catch (error) {
        if (targetGone(error)) return { kind: "notEditable" };
        throw error;
      } finally { if (created) await fs.unlink(tempPath).catch((error) => { if (!targetGone(error)) throw error; }); }
    });
    this.queues.set(key, operation);
    try { return await operation; }
    finally { if (this.queues.get(key) === operation) this.queues.delete(key); }
  }
}
