import fs from "node:fs/promises";
import { watch, type Stats } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  compileFilePattern,
  ignoredFileName,
  MAX_SEEN_FILES,
  MAX_WATCH_PATH,
  validSeenName,
} from "./schedules/watch-pattern.js";
import { S } from "./strings.js";

export interface FolderWatchHandle {
  close(): void;
  on(event: "error", listener: (error: unknown) => void): unknown;
}
export interface FolderWatchFs {
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<Pick<Stats, "dev" | "ino" | "isDirectory">>;
  lstat(path: string): Promise<Pick<Stats, "size" | "mtimeMs" | "isFile" | "isDirectory">>;
  watch(path: string, listener: () => void): FolderWatchHandle;
}
export interface ReadyFile {
  name: string;
  path: string;
  mtimeMs: number;
}
export function compareReadyFiles(a: ReadyFile, b: ReadyFile): number {
  return a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name);
}
export interface FolderWatcherOptions {
  folder: string;
  pattern?: string;
  seen?: string[];
  fs?: FolderWatchFs;
  platform?: string;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  onScan(seen: string[], files: ReadyFile[]): Promise<void>;
  onError(error: string | undefined): void;
}
interface Observation {
  size: number;
  mtimeMs: number;
  since: number;
  consumed: boolean;
}
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

export function createFolderWatcher(options: FolderWatcherOptions) {
  const io: FolderWatchFs = options.fs ?? {
    readdir: (path) => fs.readdir(path),
    stat: (path) => fs.stat(path),
    lstat: (path) => fs.lstat(path),
    watch: (path, listener) => watch(path, listener),
  };
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const matches = compileFilePattern(options.pattern, options.platform ?? process.platform);
  const eligible = (name: string) => validSeenName(name) && !ignoredFileName(name) && matches(name);
  let seen = new Set(options.seen);
  let emptyScan = false;
  let baseline = options.seen === undefined;
  let observations = new Map<string, Observation>();
  let stopped = false;
  let generation = 0;
  let handle: FolderWatchHandle | undefined;
  let identity: { dev: number; ino: number } | undefined;
  let work = Promise.resolve();
  let scanning = false;
  let again = false;
  type Timer = ReturnType<typeof setTimeout>;
  let debounce: Timer | undefined;
  let firstHint: number | undefined;
  let fallback: Timer | undefined;
  let stable: Timer | undefined;
  let retry: Timer | undefined;

  function close() {
    generation++;
    try {
      handle?.close();
    } catch {}
    handle = undefined;
    identity = undefined;
    firstHint = undefined;
    for (const timer of [debounce, fallback, stable, retry])
      if (timer !== undefined) clearTimer(timer);
    debounce = fallback = stable = retry = undefined;
  }
  function fail(error: unknown) {
    if (stopped) return;
    close();
    const reason = code(error);
    options.onError(
      reason === "ENOENT"
        ? S.schedules.watch.missing
        : reason === "ENOTDIR"
          ? S.schedules.watch.notDirectory
          : reason === "EACCES" || reason === "EPERM"
            ? S.schedules.watch.denied
            : S.schedules.watch.failed,
    );
    retry = setTimer(() => {
      retry = undefined;
      void rescan();
    }, 60_000);
  }
  function hint() {
    if (stopped || !handle) return;
    if (debounce !== undefined) clearTimer(debounce);
    firstHint ??= now();
    debounce = setTimer(
      () => {
        debounce = undefined;
        firstHint = undefined;
        void rescan();
      },
      Math.min(1000, Math.max(0, 5000 - (now() - firstHint))),
    );
  }
  function armFallback() {
    if (fallback !== undefined || stopped || !handle) return;
    fallback = setTimer(() => {
      fallback = undefined;
      void rescan();
    }, 30_000);
  }
  async function scan() {
    const version = generation;
    const current = () => !stopped && version === generation;
    if (!isAbsolute(options.folder)) throw Object.assign(new Error(), { code: "ENOENT" });
    const folder = await io.stat(options.folder);
    if (!current()) return;
    if (!folder.isDirectory()) throw Object.assign(new Error(), { code: "ENOTDIR" });
    if (handle && (identity?.dev !== folder.dev || identity.ino !== folder.ino)) {
      handle.close();
      handle = undefined;
    }
    if (!handle) {
      const opened = io.watch(options.folder, hint);
      handle = opened;
      identity = { dev: folder.dev, ino: folder.ino };
      opened.on("error", (error) => {
        if (current() && handle === opened) fail(error);
      });
    }
    const names = await io.readdir(options.folder);
    if (!current()) return;
    if (!names.length && seen.size && !emptyScan) {
      emptyScan = true;
      options.onError(undefined);
      armFallback();
      return;
    }
    emptyScan = !names.length;
    const eligibleNames = names.filter(eligible);
    const present = new Set(eligibleNames);
    const nextSeen = new Set([...seen].filter((name) => present.has(name)));
    const nextObservations = new Map<string, Observation>();
    const ready: ReadyFile[] = [];
    let needsScan = false;
    for (const name of eligibleNames) {
      const path = join(options.folder, name);
      if (path.length > MAX_WATCH_PATH) continue;
      let stat;
      try {
        stat = await io.lstat(path);
      } catch (error) {
        if (code(error) === "ENOENT") {
          nextSeen.delete(name);
          continue;
        }
        throw error;
      }
      if (!current()) return;
      if (!stat.isFile()) {
        nextSeen.delete(name);
        continue;
      }
      if (baseline) {
        nextSeen.add(name);
        nextObservations.set(name, {
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          since: now(),
          consumed: true,
        });
        continue;
      }
      const previous = observations.get(name);
      const consumed = nextSeen.has(name) || previous?.consumed === true;
      const same = previous?.size === stat.size && previous.mtimeMs === stat.mtimeMs;
      const observation = {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        since: same ? previous.since : now(),
        consumed,
      };
      nextObservations.set(name, observation);
      if (consumed) continue;
      if (same && now() - previous.since >= 1000) {
        ready.push({ name, path, mtimeMs: stat.mtimeMs });
        observation.consumed = true;
      } else needsScan = true;
    }
    if (!current()) return;
    ready.sort(compareReadyFiles);
    for (const file of ready) nextSeen.add(file.name);
    const bounded = [...nextSeen].slice(-MAX_SEEN_FILES);
    if (
      baseline ||
      ready.length ||
      bounded.length !== seen.size ||
      bounded.some((name) => !seen.has(name))
    ) {
      await options.onScan(bounded, ready);
      if (!current()) return;
    }
    seen = new Set(bounded);
    observations = nextObservations;
    baseline = false;
    options.onError(undefined);
    if (needsScan && stable === undefined)
      stable = setTimer(() => {
        stable = undefined;
        void rescan();
      }, 1000);
    armFallback();
  }
  function rescan(): Promise<void> {
    if (stopped || retry !== undefined) return work;
    if (scanning) {
      again = true;
      return work;
    }
    scanning = true;
    work = (async () => {
      do {
        again = false;
        const version = generation;
        try {
          await scan();
        } catch (error) {
          if (version === generation) fail(error);
        }
      } while (again && !stopped && retry === undefined);
    })().finally(() => {
      scanning = false;
    });
    return work;
  }
  return {
    start: rescan,
    rescan,
    idle: () => work,
    stop() {
      stopped = true;
      close();
    },
  };
}
