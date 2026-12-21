import fs from "node:fs/promises";
import { watch } from "node:fs";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFolderWatcher, type FolderWatcherOptions, type ReadyFile } from "../src/folder-watcher.js";
import { S } from "../src/strings.js";

let root: string;
const watchers: ReturnType<typeof createFolderWatcher>[] = [];
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-folder-watch-")); vi.useFakeTimers(); vi.setSystemTime("2026-12-21T12:00:00Z"); });
afterEach(async () => {
  for (const watcher of watchers.splice(0)) { watcher.stop(); await watcher.idle(); }
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers(); vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true });
});
function fixture(overrides: Partial<FolderWatcherOptions> = {}) {
  const handles: (EventEmitter & { close: ReturnType<typeof vi.fn> })[] = [];
  let hint = () => {};
  const io = {
    readdir: vi.fn((path: string) => fs.readdir(path)), lstat: vi.fn((path: string) => fs.lstat(path)),
    watch: vi.fn((_path: string, listener: () => void) => {
      hint = listener;
      const handle = Object.assign(new EventEmitter(), { close: vi.fn() }); handles.push(handle); return handle;
    }),
  };
  const batches: ReadyFile[][] = [];
  let seen: string[] | undefined;
  const onScan = vi.fn(async (names: string[], files: ReadyFile[]) => { seen = names; if (files.length) batches.push(files); });
  const onError = vi.fn();
  const watcher = createFolderWatcher({ folder: root, fs: io, onScan, onError, ...overrides }); watchers.push(watcher);
  const advance = async (time: number) => { await vi.advanceTimersByTimeAsync(time); await watcher.idle(); };
  return { watcher, io, handles, hint: () => hint(), advance, batches, onScan, onError, seen: () => seen };
}
async function file(name: string, content = "file", mtime = Date.now()) {
  const path = join(root, name); await fs.writeFile(path, content); await fs.utimes(path, mtime / 1000, mtime / 1000); return path;
}
it("baselines existing files without running, including files outside the pattern", async () => {
  await file("old.pdf"); await file("old.txt");
  const f = fixture({ pattern: "*.pdf" }); await f.watcher.start();
  expect(f.seen()).toEqual(["old.pdf", "old.txt"]); expect(f.batches).toEqual([]);
  await f.advance(30_000); expect(f.batches).toEqual([]);
});
it("debounces hints, requires a second scan and fires each file only once", async () => {
  const f = fixture(); await f.watcher.start(); await file("new.pdf");
  f.hint(); await f.advance(500); f.hint(); await f.advance(999);
  expect(f.io.readdir).toHaveBeenCalledTimes(1);
  await f.advance(1); expect(f.batches).toEqual([]);
  await f.advance(999); expect(f.batches).toEqual([]);
  await f.advance(1); expect(f.batches.flat().map((file) => file.name)).toEqual(["new.pdf"]);
  f.hint(); await f.advance(1000); await f.advance(30_000);
  expect(f.batches.flat()).toHaveLength(1);
});
it("waits for both size and mtime to stabilize", async () => {
  const f = fixture(); await f.watcher.start(); await file("writing.pdf", "a"); await f.watcher.rescan();
  await f.advance(500); await file("writing.pdf", "larger"); await f.advance(500);
  expect(f.batches).toEqual([]);
  await f.advance(500); await file("writing.pdf", "larger"); await f.advance(500);
  expect(f.batches).toEqual([]);
  await f.advance(1000); expect(f.batches.flat()).toHaveLength(1);
});
it("drops removed names and fires again after a file is added back", async () => {
  const f = fixture({ seen: [] }); await f.watcher.start(); await file("again.pdf"); await f.watcher.rescan(); await f.advance(1000);
  await fs.unlink(join(root, "again.pdf")); await f.watcher.rescan(); expect(f.seen()).toEqual([]);
  await file("again.pdf"); await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches.flat().map((file) => file.name)).toEqual(["again.pdf", "again.pdf"]);
});
it("ignores hidden files, partial downloads, subfolders and symlinks, and filters names", async () => {
  const f = fixture({ pattern: "*.pdf" }); await f.watcher.start();
  for (const name of [".hidden.pdf", "~$draft.pdf", "a.part", "a.crdownload", "a.tmp", "ignore.txt", "good.pdf"]) await file(name);
  await fs.mkdir(join(root, "sub.pdf")); await fs.writeFile(join(root, "sub.pdf", "nested.pdf"), "nested");
  await fs.symlink(join(root, "good.pdf"), join(root, "link.pdf"));
  await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches.flat().map((file) => file.name)).toEqual(["good.pdf"]);
});
it.each(["win32", "darwin", "linux"])("injects %s matching rules", async (platform) => {
  const f = fixture({ pattern: "*.PDF", platform }); await f.watcher.start();
  await file("new.pdf"); await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches.flat()).toHaveLength(platform === "linux" ? 0 : 1);
});
it("sorts a ready batch by oldest mtime first", async () => {
  const f = fixture(); await f.watcher.start();
  await file("a.pdf", "newer", Date.now() + 2000); await file("z.pdf", "older", Date.now());
  await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches[0].map((file) => file.name)).toEqual(["z.pdf", "a.pdf"]);
});
it("finds files added while closed and does not rebaseline persisted empty lists", async () => {
  await file("old.pdf");
  const first = fixture(); await first.watcher.start(); first.watcher.stop();
  await file("offline.pdf");
  const next = fixture({ seen: first.seen() }); await next.watcher.start(); expect(next.batches).toEqual([]);
  await next.advance(1000); expect(next.batches.flat().map((file) => file.name)).toEqual(["offline.pdf"]);
  next.watcher.stop();
  const empty = fixture({ seen: [] }); await empty.watcher.start(); await empty.advance(1000);
  expect(empty.batches.flat()).toHaveLength(2);
});
it("rescans every 30 seconds even when no event arrives", async () => {
  const f = fixture(); await f.watcher.start(); await file("unannounced.pdf");
  await f.advance(29_999); expect(f.batches).toEqual([]);
  await f.advance(1); expect(f.batches).toEqual([]);
  await f.advance(1000); expect(f.batches.flat()).toHaveLength(1);
});
it("retries a missing folder after 60 seconds and clears its error", async () => {
  const folder = join(root, "missing"); const f = fixture({ folder }); await f.watcher.start();
  expect(f.onError).toHaveBeenLastCalledWith(S.schedules.watch.missing);
  await fs.mkdir(folder); await fs.writeFile(join(folder, "baseline.pdf"), "old");
  await f.advance(59_999); expect(f.io.watch).not.toHaveBeenCalled();
  await f.advance(1); expect(f.io.watch).toHaveBeenCalledOnce(); expect(f.onError).toHaveBeenLastCalledWith(undefined);
  expect(f.seen()).toEqual(["baseline.pdf"]); expect(f.batches).toEqual([]);
});
it.each([
  ["EACCES", S.schedules.watch.denied], ["EPERM", S.schedules.watch.denied], ["ENOTDIR", S.schedules.watch.notDirectory],
  ["EIO", S.schedules.watch.failed],
])("uses a safe error for %s and closes the handle before retrying", async (code, text) => {
  const f = fixture(); await f.watcher.start();
  f.io.readdir.mockRejectedValueOnce(Object.assign(new Error("private error dump"), { code }));
  await f.watcher.rescan(); expect(f.onError).toHaveBeenLastCalledWith(text); expect(f.handles[0].close).toHaveBeenCalledOnce();
  await f.advance(60_000); expect(f.onError).toHaveBeenLastCalledWith(undefined); expect(f.handles).toHaveLength(2);
});
it("reports a non-directory path and recovers when it becomes a directory", async () => {
  const folder = await file("folder"); const f = fixture({ folder }); await f.watcher.start();
  expect(f.onError).toHaveBeenLastCalledWith(S.schedules.watch.notDirectory);
  await fs.unlink(folder); await fs.mkdir(folder); await f.advance(60_000);
  expect(f.onError).toHaveBeenLastCalledWith(undefined);
});
it("handles synchronous and asynchronous fs.watch failures", async () => {
  const f = fixture(); f.io.watch.mockImplementationOnce(() => { throw new Error("private"); });
  await f.watcher.start(); expect(f.onError).toHaveBeenLastCalledWith(S.schedules.watch.failed);
  await f.advance(60_000); f.handles[0].emit("error", new Error("private"));
  expect(f.handles[0].close).toHaveBeenCalledOnce();
  await f.advance(60_000); expect(f.onError).toHaveBeenLastCalledWith(undefined);
});
it("keeps the bounded seen list without refiring evicted names during the same watch", async () => {
  const f = fixture({ seen: Array.from({ length: 10_000 }, (_, i) => `old-${i}`) });
  f.io.readdir.mockResolvedValue([...Array.from({ length: 10_000 }, (_, i) => `old-${i}`), "new"]);
  const regular = await fs.lstat(await file("fixture")); const directory = await fs.lstat(root);
  f.io.lstat.mockImplementation(async (path) => path === root ? directory : regular);
  await f.watcher.start(); await f.advance(1000);
  expect(f.seen()).toHaveLength(10_000); expect(f.seen()![0]).toBe("old-1");
  await f.advance(30_000); expect(f.batches.flat().map((file) => file.name)).toEqual(["new"]);
});
it("stops immediately during an in-flight scan without publishing its results", async () => {
  const f = fixture(); await f.watcher.start();
  let resolve!: (names: string[]) => void;
  let started!: () => void;
  const reading = new Promise<void>((done) => { started = done; });
  f.io.readdir.mockImplementationOnce(() => new Promise((done) => { resolve = done; started(); }));
  const scan = f.watcher.rescan();
  await reading;
  f.watcher.stop(); resolve(["new.pdf"]); await scan;
  expect(f.onScan).toHaveBeenCalledOnce(); expect(f.handles[0].close).toHaveBeenCalledOnce();
});
it("uses and closes a real fs.watch handle without leaving timers", async () => {
  const handles: ReturnType<typeof watch>[] = [];
  const f = fixture({ fs: { readdir: (path) => fs.readdir(path), lstat: (path) => fs.lstat(path), watch: (path, callback) => {
    const handle = watch(path, callback); handles.push(handle); return handle;
  } } });
  await f.watcher.start(); const close = vi.spyOn(handles[0], "close"); f.watcher.stop(); expect(close).toHaveBeenCalledOnce();
});

it("ignores stale errors from a handle after recovery", async () => {
  const f = fixture(); await f.watcher.start(); f.handles[0].emit("error", new Error("failed"));
  await f.advance(60_000); f.handles[0].emit("error", new Error("stale"));
  expect(f.handles[1].close).not.toHaveBeenCalled(); expect(f.onError).toHaveBeenLastCalledWith(undefined);
});
it("retains literal backslashes in POSIX file names", async () => {
  if (process.platform === "win32") return;
  const f = fixture(); await f.watcher.start(); await file("literal\\name.pdf");
  await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches.flat().map((file) => file.name)).toEqual(["literal\\name.pdf"]);
});

it.each(["directory", "symlink"])("forgets a seen file replaced by a %s before it becomes a file again", async (kind) => {
  const path = await file("again.pdf"); const f = fixture(); await f.watcher.start();
  await fs.unlink(path);
  if (kind === "directory") await fs.mkdir(path);
  else await fs.symlink(root, path);
  await f.watcher.rescan(); expect(f.seen()).toEqual([]);
  await fs.rm(path, { recursive: true }); await file("again.pdf"); await f.watcher.rescan(); await f.advance(1000);
  expect(f.batches.flat().map((file) => file.name)).toEqual(["again.pdf"]);
});
