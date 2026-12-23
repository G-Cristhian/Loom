import { SECRET_MASK } from "./secret-mask.js";
import type { ProjectFileStore } from "./project-files.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug } from "./text-validation.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { MAX_RUNS_BYTES, MAX_RUNS_KEPT, readRunFiles, runFiles } from "./run-file-reader.js";
import type { SavedSchedule, Schedule, ScheduleSaveInput, ScheduleRun, ScheduleOutput } from "./schedules/schedule.js";
import type { Keychain } from "./keychain.js";
import { scheduleWebhookAccount, webhookSecret } from "./schedules/webhook.js";
import { normalizeSchedule, normalizeSavedSchedule, normalizeScheduleRun, scheduleEnabled, scheduleId } from "./schedules/schedule-validation.js";

export const MAX_RUN_FILE_BYTES = 2 * 1024 * 1024;
export { MAX_RUNS_BYTES } from "./run-file-reader.js";

export class ScheduleFileStore extends SafeDirectory {
  private readonly directory: string;
  private readonly maxRunFileBytes: number;
  private readonly maxRunsBytes: number;
  constructor(root: string, private readonly options: { maxRunFileBytes?: number; maxRunsBytes?: number; projects?: Pick<ProjectFileStore, "get">; keychain?: Keychain } = {}) {
    super(root);
    this.directory = join(this.root, "schedules");
    this.maxRunFileBytes = options.maxRunFileBytes ?? MAX_RUN_FILE_BYTES;
    this.maxRunsBytes = options.maxRunsBytes ?? MAX_RUNS_BYTES;
  }
  async initialize(): Promise<void> { await this.initializeDirectory(this.directory); }
  async keychainAvailable(): Promise<boolean> {
    try { return await this.options.keychain?.available() ?? false; }
    catch { return false; }
  }
  list(): Promise<SavedSchedule[]> {
    return this.queued(async () => (await this.listJsonFolders(this.directory, "schedule.json", normalizeSavedSchedule)).filter((item) => item.id !== "new").sort(compareByCreatedAtThenName));
  }
  get(rawId: unknown): Promise<SavedSchedule | undefined> {
    const id = scheduleId(rawId);
    return this.queued(async () => {
      if (!(await this.stat(join(this.directory, id, "schedule.json")))) return undefined;
      return { ...await this.read(id), id };
    });
  }
  webhookTarget(rawId: unknown, createdAt: string): Promise<{ url: string; secret?: string } | undefined> {
    const id = scheduleId(rawId);
    return this.queued(async () => {
      if (!(await this.stat(join(this.directory, id, "schedule.json")))) return undefined;
      const saved = await this.read(id);
      if (saved.createdAt !== createdAt || !saved.output?.webhook) return undefined;
      const { url, secret: marker } = saved.output.webhook;
      if (!marker) return { url };
      let secret: string | undefined;
      try {
        const keychain = this.options.keychain;
        if (!keychain || !await keychain.available()) throw new StorageError("keychain");
        const value = await keychain.get(scheduleWebhookAccount(id));
        if (value) secret = webhookSecret(value);
      } catch { throw new StorageError("keychain"); }
      if (!secret) throw new StorageError("invalid", "output.webhook.secret");
      return { url, secret };
    });
  }
  async writeRun(rawId: unknown, input: ScheduleRun, createdAt: string): Promise<boolean> {
    const id = scheduleId(rawId);
    const run = normalizeScheduleRun(input);
    return this.queued(async () => {
      // Share the deletion queue and never create a missing schedule folder.
      if (!(await this.stat(join(this.directory, id, "schedule.json")))) return false;
      if ((await this.read(id)).createdAt !== createdAt) return false;
      const directory = join(this.directory, id, "runs");
      await this.ensureDirectory(directory);
      const name = `${run.startedAt.replace(/[-:.]/g, "")}-${randomUUID()}.json`;
      await this.replaceFiles(this.directory, directory, { [name]: json(run) });
      const entries = await runFiles(directory);
      for (const entry of entries.slice(MAX_RUNS_KEPT)) await this.remove(join(directory, entry.name));
      return true;
    });
  }
  private async validateOutputProject(input: ScheduleSaveInput) {
    if (!input.output?.file) return;
    if (!input.projectId || !(await this.options.projects?.get(input.projectId))?.localPath) {
      throw new StorageError("invalid", "output.file");
    }
  }
  private async saveOutput<T>(id: string, input: ScheduleSaveInput, previous: Schedule | undefined,
    save: (input: Omit<ScheduleSaveInput, "output"> & { output?: ScheduleOutput }) => Promise<T>): Promise<T> {
    const { output: draft, ...fields } = input;
    const { webhook, ...other } = draft ?? {};
    const hadSecret = previous?.output?.webhook?.secret === "keychain";
    const change = webhook ? webhook.secret : hadSecret ? null : undefined;
    const hasSecret = change === undefined ? hadSecret : typeof change === "string";
    const output: ScheduleOutput = { ...other, ...(webhook ? { webhook: { url: webhook.url, ...(hasSecret ? { secret: "keychain" as const } : {}) } } : {}) };
    const account = scheduleWebhookAccount(id);
    const keychain = this.options.keychain;
    let previousSecret: string | undefined;
    let changed = false;
    if (change !== undefined) {
      try {
        if (!await this.keychainAvailable()) {
          if (change !== null) throw new StorageError("keychain");
        } else {
          previousSecret = await keychain!.get(account);
          if (change === null) await keychain!.delete(account);
          else await keychain!.set(account, change);
          changed = true;
        }
      } catch { throw new StorageError("keychain"); }
    }
    try {
      return await save({ ...fields, ...(Object.keys(output).length ? { output } : {}) });
    } catch (error) {
      if (changed) {
        try {
          if (previousSecret === undefined) await keychain!.delete(account);
          else await keychain!.set(account, previousSecret);
        } catch { /* Rollback is best effort; never expose keychain tool output. */ }
      }
      throw error;
    }
  }
  private browserSchedule(input: unknown, saved: Schedule | undefined): unknown {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    const copy = structuredClone(input) as Record<string, unknown>;
    const trigger = copy.trigger as Record<string, unknown> | undefined;
    const output = copy.output as Record<string, unknown> | undefined;
    const hook = output?.webhook as Record<string, unknown> | undefined;
    const oldHook = saved?.output?.webhook;
    if (hook?.url === "https://masked.invalid/" && oldHook) hook.url = oldHook.url;
    if (hook?.secret === SECRET_MASK && oldHook?.secret) delete hook.secret;
    const folder = trigger?.kind === "watch" ? trigger.folder : undefined;
    const oldFolder = saved?.trigger.kind === "watch" ? saved.trigger.folder : undefined;
    if (folder !== oldFolder || (output?.file || undefined) !== saved?.output?.file
      || (hook?.url || undefined) !== oldHook?.url || hook?.secret !== undefined
      || (!!saved?.output?.file && copy.projectId !== saved.projectId)) throw new StorageError("desktopOnly");
    return copy;
  }
  async create(input: unknown, browser = false): Promise<SavedSchedule> {
    if (browser) this.browserSchedule(input, undefined);
    const normalized = normalizeSchedule(input);
    await this.validateOutputProject(normalized);
    return this.createNormalized(normalized);
  }
  // Imported schedules have no project, so file output has no safe destination.
  async importDisabled(input: unknown): Promise<SavedSchedule> {
    const normalized = normalizeSchedule(input);
    if (normalized.enabled || normalized.projectId || normalized.output?.webhook) throw new StorageError("invalid");
    if (normalized.output) {
      const { notify } = normalized.output;
      normalized.output = notify === undefined ? undefined : { notify };
    }
    return this.createNormalized(normalized);
  }
  private createNormalized(normalized: ScheduleSaveInput): Promise<SavedSchedule> {
    return this.queued(async () => {
      const slug = nameSlug(normalized.name, "schedule");
      // The create form owns the /new route.
      const base = slug === "new" ? "new-schedule" : slug;
      const id = await this.uniqueFolderId(this.directory, base);
      return this.saveOutput(id, normalized, undefined, async (fields) => {
        const now = new Date().toISOString();
        const schedule: Schedule = { ...fields, createdAt: now, updatedAt: now };
        await this.createFolder(this.directory, id, { "schedule.json": json(schedule) }, ["runs"]);
        return { ...schedule, id };
      });
    });
  }
  private read(id: string): Promise<Schedule> {
    return this.readJson(join(this.directory, id, "schedule.json"), normalizeSavedSchedule);
  }
  private async write(id: string, schedule: Schedule): Promise<SavedSchedule> {
    await this.replaceFiles(this.directory, join(this.directory, id), { "schedule.json": json(schedule) }, { "schedule.json": undefined });
    return { ...schedule, id };
  }
  async update(rawId: unknown, input: unknown, browser = false): Promise<SavedSchedule> {
    const id = scheduleId(rawId);
    const desktopInput = browser ? undefined : normalizeSchedule(input);
    if (desktopInput) await this.validateOutputProject(desktopInput);
    return this.queued(async () => {
      const saved = await this.read(id);
      const normalized = desktopInput ?? normalizeSchedule(this.browserSchedule(input, saved));
      if (browser) await this.validateOutputProject(normalized);
      return this.saveOutput(id, normalized, saved, (fields) => this.write(id, { ...fields, createdAt: saved.createdAt, updatedAt: new Date().toISOString() }));
    });
  }
  async setEnabled(rawId: unknown, value: unknown): Promise<SavedSchedule> {
    const id = scheduleId(rawId);
    const enabled = scheduleEnabled(value);
    return this.queued(async () => {
      const saved = await this.read(id);
      return this.write(id, { ...saved, enabled, updatedAt: new Date().toISOString() });
    });
  }
  async delete(rawId: unknown): Promise<void> {
    const id = scheduleId(rawId);
    return this.queued(async () => {
      if (!(await this.stat(join(this.directory, id)))) return;
      let hasSecret = false;
      try { hasSecret = (await this.read(id)).output?.webhook?.secret === "keychain"; }
      catch (error) {
        // Invalid or missing schedule data must not prevent folder deletion.
        if (!(error instanceof StorageError) || error.code !== "invalid") throw error;
      }
      await this.removeFolder(this.directory, id, async () => {
        if (!hasSecret) return;
        try { await this.options.keychain?.delete(scheduleWebhookAccount(id)); }
        catch { /* The schedule is already hidden; cleanup is best effort. */ }
      });
    });
  }
  async listRuns(rawId: unknown): Promise<ScheduleRun[]> {
    // The engine must name runs <UTC timestamp as YYYYMMDDTHHmmssSSSZ>-<suffix>.json so filename order is time order.
    const id = scheduleId(rawId);
    return this.queued(async () => (await readRunFiles(join(this.directory, id, "runs"), {
      stat: (path) => this.stat(path), normalize: normalizeScheduleRun,
      maxFileBytes: this.maxRunFileBytes, maxBytes: this.maxRunsBytes,
    })).map(({ run }) => run));
  }
}
