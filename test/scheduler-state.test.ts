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
  store = new SchedulerStateStore(join(root, "data")); await store.initialize();
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const path = () => join(root, "data", "scheduler.json");
it("treats missing state as first launch, persists canonically and reopens it", async () => {
  expect(await store.get()).toBeUndefined();
  const write = vi.spyOn(fs, "writeFile"); const rename = vi.spyOn(fs, "rename");
  await store.set(scheduleDate);
  expect(write).toHaveBeenCalledWith(expect.stringContaining(".tmp-scheduler-"), expect.any(String), { encoding: "utf8", flag: "wx", mode: 0o600 });
  expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-scheduler-"), path());
  expect(JSON.parse(await fs.readFile(path(), "utf8"))).toEqual({ lastTick: scheduleDate });
  expect(await new SchedulerStateStore(join(root, "data")).get()).toBe(scheduleDate);
  expect(await fs.readdir(join(root, "data"))).toEqual(["scheduler.json"]);
});
it.each(["{", "null", "{}", '{"lastTick":"yesterday"}', '{"lastTick":123}', '{"lastTick":"2026-12-16"}'])("treats corrupt state as first launch: %s", async (raw) => {
  await fs.writeFile(path(), raw); expect(await store.get()).toBeUndefined();
  await store.set(scheduleDate); expect(await store.get()).toBe(scheduleDate);
});
it("saves the next tick without reading the old state file", async () => {
  await store.set(scheduleDate);
  const read = vi.spyOn(fs, "readFile").mockRejectedValue(new Error("old state is unreadable"));
  await store.set("2026-12-17T00:00:00.000Z");
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect(await store.get()).toBe("2026-12-17T00:00:00.000Z");
});
it.each(["write", "rename"])("preserves the completed tick and cleans staging files on %s failure", async (kind) => {
  await store.set(scheduleDate);
  if (kind === "rename") vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("failure"));
  else {
    const write = fs.writeFile;
    vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => { await write(args[0], "partial"); throw new Error("failure"); });
  }
  await expect(store.set("2026-12-17T00:00:00.000Z")).rejects.toThrow();
  expect(await store.get()).toBe(scheduleDate);
  expect(await fs.readdir(join(root, "data"))).toEqual(["scheduler.json"]);
});
it.each(["root", "file"])("refuses a linked %s without touching its target", async (kind) => {
  const target = join(root, "target");
  if (kind === "root") {
    await fs.rename(join(root, "data"), target); await fs.symlink(target, join(root, "data"));
  } else {
    await fs.writeFile(target, "private"); await fs.symlink(target, path());
  }
  expect(await store.get()).toBeUndefined();
  await expect(store.set(scheduleDate)).rejects.toMatchObject({ code: "storage" });
  if (kind === "file") expect(await fs.readFile(target, "utf8")).toBe("private");
  else expect(await fs.readdir(target)).toEqual([]);
});
it("queues writes and cleans only its own interrupted staging files", async () => {
  await fs.writeFile(join(root, "data", ".tmp-scheduler-old"), "partial");
  await fs.writeFile(join(root, "data", ".tmp-settings-old"), "leave alone");
  await store.initialize();
  await Promise.all([store.set(scheduleDate), store.set("2026-12-17T00:00:00.000Z")]);
  expect(await store.get()).toBe("2026-12-17T00:00:00.000Z");
  expect(await fs.readdir(join(root, "data"))).toEqual([".tmp-settings-old", "scheduler.json"]);
});
