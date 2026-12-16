import fs from "node:fs/promises";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { object } from "./text-validation.js";
import { normalizeProfile, type Profile, type SavedProfile } from "./profile/profile.js";

const TEMP_PREFIX = ".tmp-profile-";

export class ProfileFileStore extends SafeDirectory {
  private saved: Readonly<Profile> = Object.freeze({});
  private failed = false;
  get current(): Readonly<Profile> { return this.saved; }
  get loadFailed(): boolean { return this.failed; }

  async initialize(): Promise<void> {
    this.saved = Object.freeze({});
    this.failed = false;
    try {
      await this.ensureDirectory(this.root);
      const path = join(this.root, "profile.json");
      if (await this.stat(path)) this.saved = Object.freeze(await this.readJson(path, normalizeProfile));
    } catch { this.failed = true; }
    if (this.failed) return;
    // Profile problems and cleanup failures must never prevent startup.
    try {
      const entries = await fs.readdir(this.root, { withFileTypes: true });
      await Promise.allSettled(entries.filter((entry) => entry.isFile() && entry.name.startsWith(TEMP_PREFIX))
        .map((entry) => this.remove(join(this.root, entry.name))));
    } catch { /* Retry cleanup at the next startup. */ }
  }

  get(): Promise<SavedProfile> {
    return this.queued(async () => ({ ...this.saved, ...(this.failed ? { loadFailed: true as const } : {}) }));
  }

  async save(input: unknown): Promise<SavedProfile> {
    const changes = object(input);
    normalizeProfile(changes);
    return this.queued(async () => {
      const next = normalizeProfile({ ...this.saved, ...changes });
      try {
        await this.replaceFiles(this.root, this.root, { "profile.json": json(next) }, {}, TEMP_PREFIX);
      } catch { throw new StorageError("storage"); }
      this.saved = Object.freeze(next);
      this.failed = false;
      return { ...next };
    });
  }
}
