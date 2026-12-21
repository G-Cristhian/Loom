import fs from "node:fs/promises";
import type { Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";

export const TEMP_PREFIX = ".tmp-";
export const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

export async function lstatIfPresent(path: string): Promise<Stats | undefined> {
  try { return await fs.lstat(path); }
  catch (error) { if (missing(error)) return undefined; throw error; }
}

export class SafeDirectory {
  protected readonly root: string;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.root = resolve(root);
  }

  protected queued<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => {});
    return result;
  }

  protected async ensureDirectory(path: string): Promise<void> {
    const info = await this.stat(path);
    if (info && !info.isDirectory()) throw new StorageError("storage");
    if (!info) await fs.mkdir(path, { recursive: true });
  }

  protected async initializeDirectory(directory: string): Promise<void> {
    await this.ensureDirectory(directory);
    await this.sweepTemp(directory);
  }

  protected async uniqueFolderId(directory: string, slug: string): Promise<string> {
    if (!(await this.stat(directory))?.isDirectory()) throw new StorageError("storage");
    const taken = new Set(await fs.readdir(directory));
    let id = slug;
    for (let suffix = 2; taken.has(id); suffix++) id = `${slug}-${suffix}`;
    return id;
  }

  protected async createUniqueFolder(directory: string, slug: string, files: Record<string, string> | ((id: string) => Record<string, string>), folders: string[] = []): Promise<string> {
    const id = await this.uniqueFolderId(directory, slug);
    await this.createFolder(directory, id, typeof files === "function" ? files(id) : files, folders);
    return id;
  }

  protected async createFolder(directory: string, id: string, files: Record<string, string>, folders: string[] = []): Promise<void> {
    const temporary = await fs.mkdtemp(join(directory, TEMP_PREFIX));
    try {
      for (const [file, content] of Object.entries(files)) {
        await fs.writeFile(join(temporary, file), content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      }
      for (const folder of folders) await fs.mkdir(join(temporary, folder));
      const destination = join(directory, id);
      const occupied = await lstatIfPresent(destination);
      if (occupied) throw new StorageError("storage");
      await fs.rename(temporary, destination);
    } catch (error) {
      await this.remove(temporary).catch(() => {});
      throw error;
    }
  }

  protected async listJsonFolders<T>(directory: string, fileName: string, parse: (raw: unknown) => T): Promise<(T & { id: string })[]> {
    const info = await this.stat(directory);
    if (!info) return [];
    if (!info.isDirectory()) throw new StorageError("storage");
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const items = await Promise.all(entries
      .filter((entry) => entry.isDirectory() && validSlugId(entry.name))
      .map(async (entry): Promise<(T & { id: string }) | null> => {
        try {
          const path = join(directory, entry.name, fileName);
          return { ...await this.readJson(path, parse), id: entry.name };
        } catch { return null; }
      }));
    return items.filter((item) => item !== null);
  }

  protected async readJson<T>(path: string, parse: (raw: unknown) => T): Promise<T> {
    try {
      const info = await this.stat(path);
      if (!info) throw new StorageError("invalid");
      if (!info.isFile()) throw new StorageError("storage");
      return parse(JSON.parse(await fs.readFile(path, "utf8")));
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError(missing(error) || error instanceof SyntaxError ? "invalid" : "storage");
    }
  }

  protected async replaceFiles(directory: string, folder: string, files: Record<string, string | Uint8Array>, current: Record<string, string | undefined> = {}, temporaryPrefix = TEMP_PREFIX,
    isCurrent: () => boolean = () => true): Promise<boolean> {
    if (!(await this.stat(folder))?.isDirectory()) throw new StorageError("storage");
    const pending = new Map<string, string>();
    try {
      for (const [name, content] of Object.entries(files)) {
        const path = join(folder, name);
        const info = await lstatIfPresent(path);
        if (info && !info.isFile()) throw new StorageError("storage");
        const previous = Object.hasOwn(current, name) ? current[name] : info && typeof content === "string" ? await fs.readFile(path, "utf8") : undefined;
        if (previous === content) continue;
        const temporary = join(directory, `${temporaryPrefix}${randomUUID()}`);
        pending.set(temporary, path);
        await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      }
      const written = pending.size > 0;
      // Stage every changed file before replacing any original, preserving the supplied order.
      for (const [temporary, path] of pending) {
        if (!isCurrent()) return false;
        await fs.rename(temporary, path);
        pending.delete(temporary);
      }
      return written;
    } finally {
      await Promise.all([...pending.keys()].map((path) => fs.rm(path, { force: true })));
    }
  }

  protected async deleteItem(directory: string, id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(() => this.removeFolder(directory, id));
  }

  protected async removeFolder(directory: string, id: string, afterRename?: () => Promise<void>): Promise<void> {
    const folder = join(directory, id);
    const info = await this.stat(folder);
    if (!info) return;
    if (!info.isDirectory()) throw new StorageError("storage");
    const temporary = join(directory, `${TEMP_PREFIX}${randomUUID()}`);
    await fs.rename(folder, temporary);
    await afterRename?.();
    // Startup sweeps any leftover folder if removal is interrupted.
    try { await fs.rm(temporary, { recursive: true, force: true }); } catch { /* Best effort after hiding the item. */ }
  }

  /** Check every component inside userData before accessing a path. Never follow links. */
  protected async stat(path: string): Promise<Stats | undefined> {
    if (path !== this.root) {
      const parent = await this.stat(dirname(path));
      if (!parent) return undefined;
      if (!parent.isDirectory()) throw new StorageError("storage");
    }
    const info = await lstatIfPresent(path);
    if (info?.isSymbolicLink()) throw new StorageError("storage");
    return info;
  }

  protected async remove(path: string): Promise<void> {
    if (await this.stat(path)) await fs.rm(path, { recursive: true, force: true });
  }

  protected async sweepTemp(directory: string): Promise<void> {
    await Promise.all((await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => (entry.isDirectory() || entry.isFile()) && entry.name.startsWith(TEMP_PREFIX))
      .map((entry) => this.remove(join(directory, entry.name))));
  }

  protected async sweepRootTemp(prefix: string): Promise<void> {
    // Only clean up this store's interrupted files, without blocking startup on failure.
    try {
      const entries = await fs.readdir(this.root, { withFileTypes: true });
      await Promise.allSettled(entries.filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
        .map((entry) => this.remove(join(this.root, entry.name))));
    } catch { /* Cleanup can be retried on the next startup. */ }
  }
}
