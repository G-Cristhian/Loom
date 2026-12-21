import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { canonicalDate, normalizeCreatedAt, object, validSlugId } from "./text-validation.js";

import { MAX_SEEN_FILES, validSeenName } from "./schedules/watch-pattern.js";

const TEMP_PREFIX = ".tmp-scheduler-";
export interface ScheduleSkip { slot: string; updatedAt: string }
export interface SchedulerState { lastTick?: string; skips: Record<string, ScheduleSkip>; watches?: Record<string, { seen: string[] }> }

function normalizeState(input: unknown): SchedulerState {
  const raw = object(input);
  const lastTick = canonicalDate(raw.lastTick);
  const skips: SchedulerState["skips"] = {};
  if (raw.skips && typeof raw.skips === "object" && !Array.isArray(raw.skips)) {
    for (const [id, value] of Object.entries(raw.skips)) {
      try {
        if (!validSlugId(id)) continue;
        const skip = object(value);
        skips[id] = { slot: normalizeCreatedAt(skip.slot), updatedAt: normalizeCreatedAt(skip.updatedAt) };
      } catch { /* One invalid skip must not discard the rest of the state. */ }
    }
  }
  const watches: NonNullable<SchedulerState["watches"]> = {};
  if (raw.watches && typeof raw.watches === "object" && !Array.isArray(raw.watches)) {
    for (const [id, value] of Object.entries(raw.watches)) {
      try {
        const entry = object(value);
        if (validSlugId(id) && Array.isArray(entry.seen) && entry.seen.every(validSeenName)) {
          watches[id] = { seen: [...new Set<string>(entry.seen)].slice(-MAX_SEEN_FILES) };
        }
      } catch { /* An invalid watch entry must not discard the other schedules. */ }
    }
  }
  return { ...(lastTick ? { lastTick } : {}), skips, ...(Object.keys(watches).length ? { watches } : {}) };
}

export class SchedulerStateStore extends SafeDirectory {
  async initialize(): Promise<void> {
    await this.ensureDirectory(this.root);
    await this.sweepRootTemp(TEMP_PREFIX);
  }
  get(): Promise<SchedulerState> {
    return this.queued(async () => {
      try {
        return await this.readJson(join(this.root, "scheduler.json"), normalizeState);
      } catch { return { skips: {} }; }
    });
  }
  set(state: SchedulerState): Promise<void> {
    const saved = normalizeState(state);
    return this.queued(async () => {
      await this.replaceFiles(this.root, this.root, { "scheduler.json": json(saved) }, { "scheduler.json": undefined }, TEMP_PREFIX);
    });
  }
}
