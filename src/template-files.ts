import fs from "node:fs/promises";
import { join } from "node:path";
import { SafeDirectory } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug } from "./text-validation.js";
import {
  compareTemplates,
  formatTemplate,
  MAX_TEMPLATE_NAME,
  MAX_TEMPLATE_TEXT,
  normalizeTemplate,
  parseTemplate,
  validTemplateFile,
  type SavedTemplate,
} from "./templates/template.js";

const MAX_FILE_BYTES = MAX_TEMPLATE_TEXT * 4 + MAX_TEMPLATE_NAME * 6 + 32;

export class TemplateFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(root: string) {
    super(root);
    this.directory = join(this.root, "templates");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }

  private path(id: string): string {
    return join(this.directory, id);
  }

  private async read(id: string): Promise<SavedTemplate> {
    if (!validTemplateFile(id)) throw new StorageError("invalid");
    const path = this.path(id);
    const info = await this.stat(path);
    if (!info) throw new StorageError("invalid");
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new StorageError("storage");
    const bytes = await fs.readFile(path);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ...parseTemplate(text, id.slice(0, -3)), id, updatedAt: info.mtime.toISOString() };
  }

  list(): Promise<SavedTemplate[]> {
    return this.queued(async () => {
      const info = await this.stat(this.directory);
      if (!info) return [];
      if (!info.isDirectory()) throw new StorageError("storage");
      const entries = await fs.readdir(this.directory, { withFileTypes: true });
      const templates = await Promise.all(
        entries
          .filter((entry) => entry.isFile() && validTemplateFile(entry.name))
          .map(async (entry) => {
            try {
              return await this.read(entry.name);
            } catch {
              return null;
            }
          }),
      );
      return templates.filter((item) => item !== null).sort(compareTemplates);
    });
  }

  private async freeFileName(name: string, previousId?: string): Promise<string> {
    if (!(await this.stat(this.directory))?.isDirectory()) throw new StorageError("storage");
    const taken = new Set(
      (await fs.readdir(this.directory))
        .filter((id) => id !== previousId)
        .map((id) => id.toLowerCase()),
    );
    const slug = nameSlug(name, "template");
    for (let suffix = 1; ; suffix++) {
      const id = `${slug}${suffix === 1 ? "" : `-${suffix}`}.md`;
      if (!taken.has(id)) {
        return id === previousId?.toLowerCase() ? previousId : id;
      }
    }
  }

  async save(input: unknown, id?: unknown): Promise<SavedTemplate> {
    if (id !== undefined && !validTemplateFile(id)) throw new StorageError("invalid");
    const template = normalizeTemplate(input);
    return this.queued(async () => {
      const previous = id === undefined ? undefined : await this.read(id);
      const savedId =
        previous?.name === template.name
          ? previous.id
          : await this.freeFileName(template.name, previous?.id);
      await this.replaceFiles(this.directory, this.directory, {
        [savedId]: formatTemplate(template),
      });
      if (previous && previous.id !== savedId)
        await this.remove(this.path(previous.id)).catch(() => {});
      return this.read(savedId);
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validTemplateFile(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const path = this.path(id);
      const info = await this.stat(path);
      if (!info) return;
      if (!info.isFile()) throw new StorageError("storage");
      await this.remove(path);
    });
  }
}
