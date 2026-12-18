import type { ProjectFileStore } from "./project-files.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { SafeDirectory, TEMP_PREFIX, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug } from "./text-validation.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { readBounded } from "./bounded-file-reader.js";
import type { SavedSchedule, Schedule, ScheduleInput, ScheduleRun } from "./schedules/schedule.js";
import { normalizeSchedule, normalizeSavedSchedule, normalizeScheduleRun, scheduleEnabled, scheduleId } from "./schedules/schedule-validation.js";

export const MAX_RUN_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_RUNS_BYTES = 10 * 1024 * 1024;
const MAX_RUNS_KEPT = 200;

const runDecoder = new TextDecoder("utf-8", { fatal: true });

export class ScheduleFileStore extends SafeDirectory {
  private readonly directory: string;
  private readonly maxRunFileBytes: number;
  private readonly maxRunsBytes: number;
  constructor(root: string, private readonly options: { maxRunFileBytes?: number; maxRunsBytes?: number; projects?: Pick<ProjectFileStore, "get"> } = {}) {
    super(root);
    this.directory = join(this.root, "schedules");
    this.maxRunFileBytes = options.maxRunFileBytes ?? MAX_RUN_FILE_BYTES;
    this.maxRunsBytes = options.maxRunsBytes ?? MAX_RUNS_BYTES;
  }
  async initialize(): Promise<void> { await this.initializeDirectory(this.directory); }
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
      const entries = await this.runFiles(directory);
      for (const entry of entries.slice(MAX_RUNS_KEPT)) await this.remove(join(directory, entry.name));
      return true;
    });
  }
  private async validateOutputProject(input: ScheduleInput) {
    if (!input.output?.file) return;
    if (!input.projectId || !(await this.options.projects?.get(input.projectId))?.localPath) {
      throw new StorageError("invalid", "output.file");
    }
  }
  async create(input: unknown): Promise<SavedSchedule> {
    const normalized = normalizeSchedule(input);
    await this.validateOutputProject(normalized);
    return this.queued(async () => {
      const now = new Date().toISOString();
      const schedule: Schedule = { ...normalized, createdAt: now, updatedAt: now };
      const slug = nameSlug(schedule.name, "schedule");
      // The create form owns the /new route.
      const id = await this.createUniqueFolder(this.directory, slug === "new" ? "new-schedule" : slug, { "schedule.json": json(schedule) }, ["runs"]);
      return { ...schedule, id };
    });
  }
  private read(id: string): Promise<Schedule> {
    return this.readJson(join(this.directory, id, "schedule.json"), normalizeSavedSchedule);
  }
  private async write(id: string, schedule: Schedule): Promise<SavedSchedule> {
    await this.replaceFiles(this.directory, join(this.directory, id), { "schedule.json": json(schedule) }, { "schedule.json": undefined });
    return { ...schedule, id };
  }
  async update(rawId: unknown, input: unknown): Promise<SavedSchedule> {
    const id = scheduleId(rawId);
    const normalized = normalizeSchedule(input);
    await this.validateOutputProject(normalized);
    return this.queued(async () => {
      const saved = await this.read(id);
      return this.write(id, { ...normalized, createdAt: saved.createdAt, updatedAt: new Date().toISOString() });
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
  delete(id: unknown): Promise<void> { return this.deleteItem(this.directory, id); }
  private async runFiles(directory: string) {
    return (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith(TEMP_PREFIX))
      .sort((a, b) => b.name.localeCompare(a.name));
  }
  async listRuns(rawId: unknown): Promise<ScheduleRun[]> {
    // The engine must name runs <UTC timestamp as YYYYMMDDTHHmmssSSSZ>-<suffix>.json so filename order is time order.
    const id = scheduleId(rawId);
    return this.queued(async () => {
      const directory = join(this.directory, id, "runs");
      const info = await this.stat(directory);
      if (!info) return [];
      if (!info.isDirectory()) throw new StorageError("storage");
      const entries = await this.runFiles(directory);
      const runs: ScheduleRun[] = [];
      let remaining = this.maxRunsBytes;
      for (const entry of entries) {
        if (remaining <= 1) break;
        try {
          const path = join(directory, entry.name);
          const info = await this.stat(path);
          if (!info?.isFile() || info.size > this.maxRunFileBytes || info.size >= remaining) continue;
          const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try {
            const current = await file.stat();
            if (!current.isFile()) continue;
            const limit = Math.min(this.maxRunFileBytes, remaining - 1);
            const bytes = await readBounded(file, limit, current.size);
            remaining -= bytes.length;
            if (bytes.length > limit) continue;
            const run = normalizeScheduleRun(JSON.parse(runDecoder.decode(bytes)));
            runs.push(run);
          } finally { await file.close(); }
        } catch { /* Unreadable or invalid run files do not hide the rest of the history. */ }
      }
      const seen = new Set<string>();
      return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id))
        .filter((run) => {
          if (seen.has(run.id)) return false;
          seen.add(run.id);
          return true;
        });
    });
  }
}
