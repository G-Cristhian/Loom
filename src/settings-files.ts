import { guardrailRulesError, validGuardrailRules } from "./guardrails/guardrails.js";
import { join } from "node:path";
import { open, rm, lstat } from "node:fs/promises";
import { constants } from "node:fs";
import { createSystemKeychain, type Keychain } from "./keychain.js";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { validExecutable } from "./command-path.js";
import {
  isTheme,
  normalizeSettings,
  validPathString,
  type BrowserAccessSettings,
  type CliBackend,
  type SavedSettings,
} from "./settings/settings.js";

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
  private passcode: string | undefined;
  private passcodeError: Error | undefined;
  constructor(
    root: string,
    private readonly keychain: Keychain = createSystemKeychain(),
  ) {
    super(root);
  }
  private get secretPath() {
    return join(this.root, "browser-access-passcode");
  }
  get browserAccessError(): string | undefined {
    return this.passcodeError?.message;
  }
  async getPasscode(): Promise<string | undefined> {
    if (this.passcodeError) throw this.passcodeError;
    return this.passcode;
  }
  async setPasscode(value: string): Promise<void> {
    this.assertWritable();
    if (this.passcodeError) throw this.passcodeError;
    let stored = false;
    try {
      if (await this.keychain.available()) {
        await this.keychain.set("browser-access:passcode", value);
        stored = true;
      }
    } catch {}
    if (stored) await rm(this.secretPath, { force: true });
    else {
      const file = await open(
        this.secretPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.chmod(0o600);
        await file.truncate();
        await file.writeFile(value);
      } finally {
        await file.close();
      }
    }
    this.passcode = value;
  }
  get current(): Readonly<SavedSettings> {
    return this.saved;
  }
  get loadFailed(): boolean {
    return this.failed;
  }

  async initialize(): Promise<void> {
    this.failed = false;
    this.passcode = undefined;
    this.passcodeError = undefined;
    try {
      await this.ensureDirectory(this.root);
      this.saved = Object.freeze(
        await this.readJson(join(this.root, "settings.json"), normalizeSettings),
      );
    } catch (error) {
      this.saved = Object.freeze({});
      this.failed = !(error instanceof StorageError && error.code === "invalid");
    }
    if (this.failed) return;
    const legacy = this.saved.browserAccess?.passcode;
    try {
      let fallback: string | undefined;
      try {
        const file = await open(
          this.secretPath,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          if (!(await file.stat()).isFile()) throw new Error("Invalid passcode file");
          fallback = await file.readFile("utf8");
        } finally {
          await file.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      let secret: string | undefined;
      let available = false;
      try {
        available = await this.keychain.available();
      } catch {}
      if (available) {
        secret = await this.keychain.get("browser-access:passcode");
        if (!secret && !legacy && !fallback) {
          let agentExists = true;
          try {
            await lstat(join(this.root, "agents", "browser-access-passcode"));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") agentExists = false;
            else throw error;
          }
          if (!agentExists) {
            const old = await this.keychain.get("browser-access-passcode");
            if (old) {
              await this.keychain.set("browser-access:passcode", old);
              await this.keychain.delete("browser-access-passcode");
              secret = old;
            }
          }
        }
      }
      this.passcode = legacy ?? fallback ?? secret;
      if (legacy || fallback) await this.setPasscode(this.passcode!);
      if (legacy && this.saved.browserAccess) {
        const { passcode: _passcode, ...browserAccess } = this.saved.browserAccess;
        await this.write({ browserAccess });
      }
    } catch (error) {
      this.passcodeError =
        error instanceof Error ? error : new Error("Could not load browser access passcode");
    }
    await this.sweepRootTemp(TEMP_PREFIX);
  }

  get(): Promise<SavedSettings> {
    return this.queued(async () => ({
      ...publicSettings(this.saved),
      ...(this.failed ? { loadFailed: true as const } : {}),
    }));
  }

  async setBrowserAccess(browserAccess: BrowserAccessSettings): Promise<void> {
    this.assertWritable();
    const { passcode, ...safe } = browserAccess;
    if (passcode) await this.setPasscode(passcode);
    await this.write({ browserAccess: safe });
  }

  async setGuardrails(rules: unknown): Promise<SavedSettings> {
    this.assertWritable();
    if (!validGuardrailRules(rules))
      throw new StorageError("invalid", undefined, "invalid", guardrailRulesError(rules));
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
        await this.replaceFiles(
          this.root,
          this.root,
          { "settings.json": json(next) },
          {},
          TEMP_PREFIX,
        );
        this.saved = Object.freeze(next);
        return publicSettings(next);
      } catch {
        throw new StorageError("storage");
      }
    });
  }
}
