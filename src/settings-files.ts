import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { object } from "./text-validation.js";
import { validExecutable } from "./command-path.js";
import { isTheme, normalizeSettings, validPathString, type SavedSettings } from "./settings/settings.js";

export class SettingsFileStore extends SafeDirectory {
  private saved: Readonly<SavedSettings> = Object.freeze(normalizeSettings(undefined));
  private loaded = false;
  get current(): Readonly<SavedSettings> { return this.saved; }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      await this.initializeDirectory(this.root);
      this.saved = Object.freeze(await this.readJson(join(this.root, "settings.json"), normalizeSettings));
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== "invalid") throw new StorageError("storage");
      this.saved = Object.freeze(normalizeSettings(undefined));
    }
    this.loaded = true;
  }

  get(): Promise<SavedSettings> {
    return this.queued(async () => { await this.load(); return { ...this.saved }; });
  }

  async update(patch: unknown): Promise<SavedSettings> {
    const value = object(patch);
    const changes: Partial<SavedSettings> = {};
    for (const [key, input] of Object.entries(value)) {
      if (key === "theme") {
        if (!isTheme(input)) throw new StorageError("invalid");
        changes.theme = input; changes.themeSaved = true;
      } else if (key === "claudePath" || key === "codexPath") {
        if (!validPathString(input) || (input !== "" && !validExecutable(input))) throw new StorageError("invalid");
        changes[key] = input || undefined;
      } else throw new StorageError("invalid");
    }
    return this.queued(async () => {
      try {
        await this.load();
        const next = { ...this.saved, ...changes };
        const { themeSaved, theme, ...paths } = next;
        await this.ensureDirectory(this.root);
        await this.replaceFiles(this.root, this.root, { "settings.json": json({ ...(themeSaved ? { theme } : {}), ...paths }) });
        this.saved = Object.freeze(next);
        return { ...next };
      } catch { throw new StorageError("storage"); }
    });
  }
}
