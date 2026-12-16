import fs from "node:fs/promises";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { validExecutable } from "./command-path.js";
import { isTheme, normalizeSettings, validPathString, type CliBackend, type SavedSettings } from "./settings/settings.js";

const TEMP_PREFIX = ".tmp-settings-";

export class SettingsFileStore extends SafeDirectory {
  private saved: Readonly<SavedSettings> = Object.freeze({});
  private failed = false;
  get current(): Readonly<SavedSettings> { return this.saved; }
  get loadFailed(): boolean { return this.failed; }

  async initialize(): Promise<void> {
    this.failed = false;
    try {
      await this.ensureDirectory(this.root);
      this.saved = Object.freeze(await this.readJson(join(this.root, "settings.json"), normalizeSettings));
    } catch (error) {
      this.saved = Object.freeze({});
      this.failed = !(error instanceof StorageError && error.code === "invalid");
    }
    if (this.failed) return;
    // Only clean up this store's interrupted writes, and never block startup on cleanup.
    try {
      const entries = await fs.readdir(this.root, { withFileTypes: true });
      await Promise.allSettled(entries.filter((entry) => entry.isFile() && entry.name.startsWith(TEMP_PREFIX))
        .map((entry) => this.remove(join(this.root, entry.name))));
    } catch { /* Cleanup can be retried on the next startup. */ }
  }

  get(): Promise<SavedSettings> {
    return this.queued(async () => ({ ...this.saved, ...(this.failed ? { loadFailed: true as const } : {}) }));
  }

  async setTheme(theme: unknown): Promise<SavedSettings> {
    this.assertWritable();
    if (!isTheme(theme)) throw new StorageError("invalid");
    return this.write({ theme });
  }

  async setCliPath(backend: CliBackend, path: string): Promise<SavedSettings> {
    this.assertWritable();
    if (!validPathString(path) || !validExecutable(path)) throw new StorageError("invalid");
    return this.write({ [backend === "claude" ? "claudePath" : "codexPath"]: path });
  }

  async resetCliPath(backend: CliBackend): Promise<SavedSettings> {
    this.assertWritable();
    return this.write({ [backend === "claude" ? "claudePath" : "codexPath"]: undefined });
  }

  private assertWritable(): void {
    if (this.failed) throw new StorageError("storage");
  }

  private write(changes: Partial<SavedSettings>): Promise<SavedSettings> {
    return this.queued(async () => {
      try {
        this.assertWritable();
        const next = { ...this.saved, ...changes };
        await this.replaceFiles(this.root, this.root, { "settings.json": json(next) }, {}, TEMP_PREFIX);
        this.saved = Object.freeze(next);
        return { ...next };
      } catch { throw new StorageError("storage"); }
    });
  }
}
