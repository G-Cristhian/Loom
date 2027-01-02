import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { scheduleDate } from "./schedule-fixtures.js";

let root: string;
let store: SchedulerStateStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-scheduler-state-"));
  store = new SchedulerStateStore(join(root, "data"));
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const path = () => join(root, "data", "scheduler.json");
it("treats missing state as first launch, persists canonically and reopens it", async () => {
  expect(await store.get()).toEqual({ skips: {} });
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  await store.set({ lastTick: scheduleDate, skips: {} });
  expect(write).toHaveBeenCalledWith(
    expect.stringContaining(".tmp-scheduler-"),
    expect.any(String),
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-scheduler-"), path());
  expect(JSON.parse(await fs.readFile(path(), "utf8"))).toEqual({
    lastTick: scheduleDate,
    skips: {},
  });
  expect(await new SchedulerStateStore(join(root, "data")).get()).toEqual({
    lastTick: scheduleDate,
    skips: {},
  });
  expect(await fs.readdir(join(root, "data"))).toEqual(["scheduler.json"]);
});
it.each([
  "{",
  "null",
  "{}",
  '{"lastTick":"yesterday"}',
  '{"lastTick":123}',
  '{"lastTick":"2026-12-16"}',
])("treats corrupt state as first launch: %s", async (raw) => {
  await fs.writeFile(path(), raw);
  expect(await store.get()).toEqual({ skips: {} });
  await store.set({ lastTick: scheduleDate, skips: {} });
  expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: {} });
});
it("saves the next tick without reading the old state file", async () => {
  await store.set({ lastTick: scheduleDate, skips: {} });
  const read = vi.spyOn(fs, "readFile").mockRejectedValue(new Error("old state is unreadable"));
  await store.set({ lastTick: "2026-12-17T00:00:00.000Z", skips: {} });
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect(await store.get()).toEqual({ lastTick: "2026-12-17T00:00:00.000Z", skips: {} });
});
it.each(["write", "rename"])(
  "preserves the completed tick and cleans staging files on %s failure",
  async (kind) => {
    await store.set({ lastTick: scheduleDate, skips: {} });
    if (kind === "rename") vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("failure"));
    else {
      const write = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
        await write(args[0], "partial");
        throw new Error("failure");
      });
    }
    await expect(store.set({ lastTick: "2026-12-17T00:00:00.000Z", skips: {} })).rejects.toThrow();
    expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: {} });
    expect(await fs.readdir(join(root, "data"))).toEqual(["scheduler.json"]);
  },
);
it.each(["root", "file"])("refuses a linked %s without touching its target", async (kind) => {
  const target = join(root, "target");
  if (kind === "root") {
    await fs.rename(join(root, "data"), target);
    await fs.symlink(target, join(root, "data"));
  } else {
    await fs.writeFile(target, "private");
    await fs.symlink(target, path());
  }
  expect(await store.get()).toEqual({ skips: {} });
  await expect(store.set({ lastTick: scheduleDate, skips: {} })).rejects.toMatchObject({
    code: "storage",
  });
  if (kind === "file") expect(await fs.readFile(target, "utf8")).toBe("private");
  else expect(await fs.readdir(target)).toEqual([]);
});
it("queues writes and cleans only its own interrupted staging files", async () => {
  await fs.writeFile(join(root, "data", ".tmp-scheduler-old"), "partial");
  await fs.writeFile(join(root, "data", ".tmp-settings-old"), "leave alone");
  await store.initialize();
  await Promise.all([
    store.set({ lastTick: scheduleDate, skips: {} }),
    store.set({ lastTick: "2026-12-17T00:00:00.000Z", skips: {} }),
  ]);
  expect(await store.get()).toEqual({ lastTick: "2026-12-17T00:00:00.000Z", skips: {} });
  expect(await fs.readdir(join(root, "data"))).toEqual([".tmp-settings-old", "scheduler.json"]);
});

it("round trips skips alongside the tick and reopens them", async () => {
  const saved = {
    lastTick: scheduleDate,
    skips: { review: { slot: "2026-12-17T12:00:00.000Z", updatedAt: scheduleDate } },
  };
  await store.set(saved);
  expect(await new SchedulerStateStore(join(root, "data")).get()).toEqual(saved);
  expect(JSON.parse(await fs.readFile(path(), "utf8"))).toEqual(saved);
});
it("loads an old file without skips", async () => {
  await fs.writeFile(path(), JSON.stringify({ lastTick: scheduleDate }));
  expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: {} });
});
it.each([
  null,
  [],
  "skip",
  {},
  { slot: scheduleDate },
  { updatedAt: scheduleDate },
  { slot: "tomorrow", updatedAt: scheduleDate },
  { slot: scheduleDate, updatedAt: 1 },
])("drops an invalid skip entry %j without losing valid state", async (bad) => {
  const good = { slot: "2026-12-17T12:00:00.000Z", updatedAt: scheduleDate };
  await fs.writeFile(
    path(),
    JSON.stringify({ lastTick: scheduleDate, skips: { good, bad, "../private": good } }),
  );
  expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: { good } });
});
it.each([null, [], "skips", 42])("ignores malformed skips %j", async (skips) => {
  await fs.writeFile(path(), JSON.stringify({ lastTick: scheduleDate, skips }));
  expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: {} });
});
