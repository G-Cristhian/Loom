import { guardrailRulesError, validGuardrailRules } from "./guardrails/guardrails.js";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { validExecutable } from "./command-path.js";
import { isTheme, normalizeSettings, validPathString, type BrowserAccessSettings, type CliBackend, type SavedSettings } from "./settings/settings.js";

function publicSettings(saved: Readonly<SavedSettings>): SavedSettings {
  const { browserAccess, ...rest } = saved;
  if (!browserAccess) return { ...rest };
  const { passcode: _passcode, ...publicBrowserAccess } = browserAccess;
  return { ...rest, browserAccess: publicBrowserAccess };
}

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
    await this.sweepRootTemp(TEMP_PREFIX);
  }

  get(): Promise<SavedSettings> {
    return this.queued(async () => ({ ...publicSettings(this.saved), ...(this.failed ? { loadFailed: true as const } : {}) }));
  }

  async setBrowserAccess(browserAccess: BrowserAccessSettings): Promise<void> {
    this.assertWritable();
    await this.write({ browserAccess });
  }

  async setGuardrails(rules: unknown): Promise<SavedSettings> {
    this.assertWritable();
    if (!validGuardrailRules(rules)) throw new StorageError("invalid", undefined, "invalid", guardrailRulesError(rules));
    return this.write({ guardrails: structuredClone(rules) });
  }

  async setTheme(theme: unknown): Promise<SavedSettings> {
    this.assertWritable();
    if (!isTheme(theme)) throw new StorageError("invalid");
    return this.write({ theme });
  }

  async setCliPath(backend: CliBackend, path: string): Promise<SavedSettings> {
    this.assertWritable();
    if (!validPathString(path) || !validExecutable(path)) throw new StorageError("invalid");
    return this.write({ [`${backend}Path`]: path });
  }

  async resetCliPath(backend: CliBackend): Promise<SavedSettings> {
    this.assertWritable();
    return this.write({ [`${backend}Path`]: undefined });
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
        return publicSettings(next);
      } catch { throw new StorageError("storage"); }
    });
  }
}
