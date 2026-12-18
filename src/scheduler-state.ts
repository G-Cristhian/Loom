import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { normalizeCreatedAt, object } from "./text-validation.js";

const TEMP_PREFIX = ".tmp-scheduler-";

export class SchedulerStateStore extends SafeDirectory {
  async initialize(): Promise<void> {
    await this.ensureDirectory(this.root);
    await this.sweepRootTemp(TEMP_PREFIX);
  }
  get(): Promise<string | undefined> {
    return this.queued(async () => {
      try {
        return await this.readJson(join(this.root, "scheduler.json"), (raw) => normalizeCreatedAt(object(raw).lastTick));
      } catch { return undefined; }
    });
  }
  set(lastTick: string): Promise<void> {
    return this.queued(async () => {
      await this.replaceFiles(this.root, this.root, { "scheduler.json": json({ lastTick: normalizeCreatedAt(lastTick) }) }, { "scheduler.json": undefined }, TEMP_PREFIX);
    });
  }
}
