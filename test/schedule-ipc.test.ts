import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { ipcFixture } from "./agent-fixtures.js";
import { scheduleInput } from "./schedule-fixtures.js";

let root: string;
let store: ScheduleFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-schedule-ipc-"));
  store = new ScheduleFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const calls: [string, unknown[]][] = [
  ["notificationsSupported", []],
  ["list", []],
  ["create", [scheduleInput()]],
  ["update", ["daily-review", scheduleInput()]],
  ["setEnabled", ["daily-review", false]],
  ["delete", ["daily-review"]],
  ["listRuns", ["daily-review"]],
  ["runNow", ["daily-review"]],
  ["skipNext", ["daily-review", "2026-12-19T15:00:00.000Z"]],
  ["status", ["daily-review"]],
  ["keychainAvailable", []],
  ["chooseFolder", []],
];
it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects a %s sender on every schedule channel",
  async (kind) => {
    const f = ipcFixture({ schedules: store });
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [method, args] of calls)
      expect(await f.invoke(`schedules:${method}`, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
    expect(await store.list()).toEqual([]);
  },
);
it("rejects incorrect argument counts on every channel", async () => {
  const f = ipcFixture({ schedules: store });
  for (const [method, args] of calls) {
    expect(await f.invoke(`schedules:${method}`, ...args, "extra")).toEqual({
      ok: false,
      code: "invalid",
    });
    if (args.length)
      expect(await f.invoke(`schedules:${method}`, ...args.slice(1))).toEqual({
        ok: false,
        code: "invalid",
      });
  }
});
it("validates untrusted payloads through the main process store", async () => {
  const f = ipcFixture({ schedules: store });
  for (const input of [
    null,
    [],
    {},
    { ...scheduleInput(), enabled: "true" },
    { ...scheduleInput(), agentId: "../private" },
    { ...scheduleInput(), projectId: "../private" },
    { ...scheduleInput(), createdAt: "spoofed" },
    { ...scheduleInput(), trigger: { kind: "cron", expression: "@daily" } },
  ]) {
    expect(await f.invoke("schedules:create", input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("schedules:update", "daily-review", input)).toEqual({
      ok: false,
      code: "invalid",
    });
  }
  expect(await f.invoke("schedules:setEnabled", "daily-review", "true")).toEqual({
    ok: false,
    code: "invalid",
  });
  for (const [method, args] of calls.slice(3, 10))
    expect(await f.invoke(`schedules:${method}`, "../private", ...args.slice(1))).toEqual({
      ok: false,
      code: "invalid",
    });
  expect(await store.list()).toEqual([]);
});
it("round trips CRUD, toggle and empty run history without exposing filesystem errors", async () => {
  const f = ipcFixture({ schedules: store });
  const created = await f.invoke("schedules:create", scheduleInput());
  expect(created.ok).toBe(true);
  expect(await f.invoke("schedules:list")).toMatchObject({
    ok: true,
    value: [{ id: "daily-review" }],
  });
  expect(
    await f.invoke("schedules:update", "daily-review", scheduleInput({ name: "Changed" })),
  ).toMatchObject({ ok: true, value: { name: "Changed" } });
  expect(await f.invoke("schedules:setEnabled", "daily-review", false)).toMatchObject({
    ok: true,
    value: { enabled: false },
  });
  expect(await f.invoke("schedules:listRuns", "daily-review")).toEqual({ ok: true, value: [] });
  expect(await f.invoke("schedules:delete", "daily-review")).toEqual({
    ok: true,
    value: undefined,
  });
  for (const [method, args] of calls.slice(1, 7)) {
    vi.spyOn(store, method as keyof ScheduleFileStore).mockRejectedValueOnce(
      new Error("/private/path: filesystem error"),
    );
    expect(await f.invoke(`schedules:${method}`, ...args)).toEqual({ ok: false, code: "storage" });
  }
});

it("routes manual controls and status through the storage wrapper", async () => {
  const scheduler: Parameters<typeof import("../src/schedule-ipc.js").registerScheduleHandlers>[3] =
    {
      runNow: vi.fn(async () => ({ ok: false, reason: "alreadyRunning" }) as const),
      skipNext: vi.fn(async () => ({ ok: true, slot: "2026-12-19T15:00:00.000Z" }) as const),
      status: vi.fn(async () => ({ running: true })),
    };
  const f = ipcFixture({ schedules: store, scheduler });
  expect(await f.invoke("schedules:runNow", "daily-review")).toEqual({
    ok: true,
    value: { ok: false, reason: "alreadyRunning" },
  });
  expect(await f.invoke("schedules:skipNext", "daily-review", "2026-12-19T15:00:00.000Z")).toEqual({
    ok: true,
    value: { ok: true, slot: "2026-12-19T15:00:00.000Z" },
  });
  expect(await f.invoke("schedules:status", "daily-review")).toEqual({
    ok: true,
    value: { running: true },
  });
  for (const method of ["runNow", "skipNext", "status"] as const) {
    const args =
      method === "skipNext" ? ["daily-review", "2026-12-19T15:00:00.000Z"] : ["daily-review"];
    expect(scheduler[method]).toHaveBeenCalledExactlyOnceWith(...args);
    vi.mocked(scheduler[method]).mockRejectedValueOnce(new Error("private filesystem error"));
    expect(await f.invoke(`schedules:${method}`, ...args)).toEqual({ ok: false, code: "storage" });
  }
});
it("rejects invalid expected slots before calling the scheduler", async () => {
  const scheduler = {
    runNow: vi.fn(async () => ({ ok: true }) as const),
    skipNext: vi.fn(async () => ({ ok: true, slot: "2026-12-19T15:00:00.000Z" }) as const),
    status: vi.fn(async () => ({ running: false })),
  };
  const f = ipcFixture({ schedules: store, scheduler });
  for (const slot of [
    undefined,
    null,
    1,
    {},
    [],
    "",
    "invalid",
    "2026-12-19",
    "2026-12-19T15:00:00Z",
    "2026-02-30T15:00:00.000Z",
  ]) {
    expect(await f.invoke("schedules:skipNext", "daily-review", slot)).toEqual({
      ok: false,
      code: "invalid",
    });
  }
  expect(scheduler.skipNext).not.toHaveBeenCalled();
});

it("returns a field error for invalid output paths and projects without local folders", async () => {
  const f = ipcFixture({ schedules: store });
  const saved = await store.create(scheduleInput());
  for (const input of [
    scheduleInput({ output: { file: "../private" } }),
    scheduleInput({ output: { file: "notes/log.md" } }),
  ]) {
    expect(await f.invoke("schedules:create", input)).toEqual({
      ok: false,
      code: "invalid",
      field: "output.file",
    });
    expect(await f.invoke("schedules:update", saved.id, input)).toEqual({
      ok: false,
      code: "invalid",
      field: "output.file",
    });
  }
});

it("chooses only a directory and handles cancel through the storage wrapper", async () => {
  const f = ipcFixture({ schedules: store });
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [root] });
  expect(await f.invoke("schedules:chooseFolder")).toEqual({ ok: true, value: root });
  expect(f.dialog.showOpenDialog).toHaveBeenCalledWith(expect.anything(), {
    title: "Choose folder",
    properties: ["openDirectory"],
  });
  expect(await f.invoke("schedules:chooseFolder")).toEqual({ ok: true, value: undefined });
  f.dialog.showOpenDialog.mockRejectedValueOnce(new Error("private"));
  expect(await f.invoke("schedules:chooseFolder")).toEqual({ ok: false, code: "storage" });
});
it("reconciles the watcher after each successful schedule mutation", async () => {
  const scheduler = {
    runNow: async () => ({ ok: true }) as const,
    skipNext: async () => ({ ok: false, reason: "noUpcomingSlot" }) as const,
    status: async () => ({ running: false }),
    scheduleChanged: vi.fn(async (_id: string) => {}),
  };
  const f = ipcFixture({ schedules: store, scheduler });
  const input = scheduleInput({ trigger: { kind: "watch", folder: root } });
  await f.invoke("schedules:create", input);
  await f.invoke("schedules:update", "daily-review", input);
  await f.invoke("schedules:setEnabled", "daily-review", false);
  await f.invoke("schedules:delete", "daily-review");
  expect(scheduler.scheduleChanged.mock.calls).toEqual(
    Array.from({ length: 4 }, () => ["daily-review"]),
  );
});

it("returns successful create, update, enable and delete results when watcher sync rejects", async () => {
  const error = new Error("scheduler state unavailable");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const scheduler = {
    runNow: async () => ({ ok: true }) as const,
    skipNext: async () => ({ ok: false, reason: "noUpcomingSlot" }) as const,
    status: async () => ({ running: false }),
    scheduleChanged: vi.fn(async () => {
      throw error;
    }),
  };
  const f = ipcFixture({ schedules: store, scheduler });
  const input = scheduleInput({ enabled: false, trigger: { kind: "watch", folder: root } });
  expect(await f.invoke("schedules:create", input)).toMatchObject({
    ok: true,
    value: { id: "daily-review" },
  });
  expect(await store.list()).toHaveLength(1);
  expect(
    await f.invoke("schedules:update", "daily-review", { ...input, name: "Renamed" }),
  ).toMatchObject({ ok: true, value: { name: "Renamed" } });
  expect((await store.get("daily-review"))?.name).toBe("Renamed");
  expect(await f.invoke("schedules:setEnabled", "daily-review", true)).toMatchObject({
    ok: true,
    value: { enabled: true },
  });
  expect((await store.get("daily-review"))?.enabled).toBe(true);
  expect(await f.invoke("schedules:delete", "daily-review")).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await store.list()).toEqual([]);
  expect(log).toHaveBeenCalledTimes(4);
  expect(log).toHaveBeenLastCalledWith("Could not sync saved schedule", error);
});
