import fs from "node:fs/promises";
import { join } from "node:path";
import { SafeDirectory } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import { compareTemplates, formatTemplate, MAX_TEMPLATE_NAME, MAX_TEMPLATE_TEXT, normalizeTemplate, parseTemplate, type SavedTemplate } from "./templates/template.js";

// Allow UTF-8 text and JSON-escaped names, while bounding reads before decoding.
const MAX_FILE_BYTES = MAX_TEMPLATE_TEXT * 4 + MAX_TEMPLATE_NAME * 6 + 32;

export class TemplateFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(root: string) {
    super(root);
    this.directory = join(this.root, "templates");
  }

  private path(id: string): string { return join(this.directory, `${id}.md`); }

  private async read(id: string): Promise<SavedTemplate> {
    const path = this.path(id);
    const info = await this.stat(path);
    if (!info) throw new StorageError("invalid");
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new StorageError("storage");
    const bytes = await fs.readFile(path);
    if (bytes.length > MAX_FILE_BYTES) throw new StorageError("invalid");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ...parseTemplate(text, id), id, updatedAt: info.mtime.toISOString() };
  }

  list(): Promise<SavedTemplate[]> {
    return this.queued(async () => {
      const info = await this.stat(this.directory);
      if (!info) return [];
      if (!info.isDirectory()) throw new StorageError("storage");
      const entries = await fs.readdir(this.directory, { withFileTypes: true });
      const templates = await Promise.all(entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && validSlugId(entry.name.slice(0, -3)))
        .map(async (entry) => {
          try { return await this.read(entry.name.slice(0, -3)); }
          catch { return null; }
        }));
      return templates.filter((item) => item !== null).sort(compareTemplates);
    });
  }

  async save(input: unknown, id?: unknown): Promise<SavedTemplate> {
    if (id !== undefined && !validSlugId(id)) throw new StorageError("invalid");
    const template = normalizeTemplate(input);
    return this.queued(async () => {
      const previous = id === undefined ? undefined : await this.read(id);
      await this.initializeDirectory(this.directory);
      let nextId = previous?.id;
      if (!previous || previous.name !== template.name) {
        const slug = nameSlug(template.name, "template");
        const taken = new Set(await fs.readdir(this.directory));
        nextId = slug;
        for (let suffix = 2; nextId !== id && taken.has(`${nextId}.md`); suffix++) nextId = `${slug}-${suffix}`;
      }
      const savedId = nextId!;
      await this.replaceFiles(this.directory, this.directory, { [`${savedId}.md`]: formatTemplate(template) });
      if (previous && previous.id !== savedId) await this.remove(this.path(previous.id));
      return this.read(savedId);
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const path = this.path(id);
      const info = await this.stat(path);
      if (!info) return;
      if (!info.isFile()) throw new StorageError("storage");
      await this.remove(path);
    });
  }
}
