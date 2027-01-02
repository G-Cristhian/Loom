import fs from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { TEMP_PREFIX } from "../src/safe-directory.js";
import { deferred, draft, fakeKeychain, fakeSessionRunner, ipcFixture } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";

let root: string;
let store: ScheduleFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-schedules-"));
  store = new ScheduleFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});
const folder = (id: string) => join(root, "schedules", id);

it("creates complete schedules with empty history, unique slugs, canonical dates and no template id", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(scheduleDate);
  const saved = await store.create(scheduleInput({ projectId: "old-project" }));
  expect(saved).toEqual({
    ...scheduleInput({ projectId: "old-project" }),
    id: "daily-review",
    createdAt: scheduleDate,
    updatedAt: scheduleDate,
  });
  expect(JSON.parse(await fs.readFile(join(folder(saved.id), "schedule.json"), "utf8"))).toEqual({
    ...scheduleInput({ projectId: "old-project" }),
    createdAt: scheduleDate,
    updatedAt: scheduleDate,
  });
  expect(await fs.readdir(folder(saved.id))).toEqual(["runs", "schedule.json"]);
  expect(await fs.readdir(join(folder(saved.id), "runs"))).toEqual([]);
  expect((await store.create(scheduleInput())).id).toBe("daily-review-2");
  expect((await store.create(scheduleInput({ name: "New" }))).id).toBe("new-schedule");
  expect((await store.create(scheduleInput({ name: "???" }))).id).toBe("schedule");
  expect(await store.listRuns(saved.id)).toEqual([]);
});
it("updates in place preserving creation date and history, and toggles only enabled", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(scheduleDate);
  const saved = await store.create(scheduleInput());
  await fs.writeFile(join(folder(saved.id), "runs", "run.json"), JSON.stringify(scheduleRun()));
  vi.setSystemTime("2026-12-17T12:00:00.000Z");
  const updated = await store.update(
    saved.id,
    scheduleInput({ name: "Renamed", trigger: { kind: "cron", expression: "0 9 * * MON" } }),
  );
  expect(updated).toMatchObject({
    id: saved.id,
    name: "Renamed",
    createdAt: saved.createdAt,
    updatedAt: "2026-12-17T12:00:00.000Z",
  });
  expect(await store.setEnabled(saved.id, false)).toEqual({ ...updated, enabled: false });
  expect(await store.list()).toEqual([{ ...updated, enabled: false }]);
  expect(await store.listRuns(saved.id)).toEqual([scheduleRun()]);
});
it("skips malformed, unreadable, invalid and temporary schedules while sorting valid ones", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(scheduleDate);
  const z = await store.create(scheduleInput({ name: "Z" }));
  const a = await store.create(scheduleInput({ name: "A" }));
  for (const [id, content] of [
    ["bad-json", "{"],
    ["bad-fields", "{}"],
    ["bad-date", JSON.stringify({ ...scheduleInput(), createdAt: scheduleDate })],
  ]) {
    await fs.mkdir(folder(id));
    await fs.writeFile(join(folder(id), "schedule.json"), content);
  }
  await fs.mkdir(join(folder("unreadable"), "schedule.json"), { recursive: true });
  await fs.mkdir(folder(".tmp-hidden"));
  await fs.writeFile(
    join(folder(".tmp-hidden"), "schedule.json"),
    JSON.stringify({ ...scheduleInput(), createdAt: scheduleDate, updatedAt: scheduleDate }),
  );
  expect(await store.list()).toEqual([a, z]);
});
it("validates fields on create and update before writing", async () => {
  const saved = await store.create(scheduleInput());
  const before = await fs.readFile(join(folder(saved.id), "schedule.json"), "utf8");
  for (const input of [
    null,
    [],
    {},
    scheduleInput({ name: "" }),
    { ...scheduleInput(), enabled: "yes" },
    { ...scheduleInput(), createdAt: scheduleDate },
  ]) {
    await expect(store.create(input)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.update(saved.id, input)).rejects.toMatchObject({ code: "invalid" });
  }
  expect(await fs.readFile(join(folder(saved.id), "schedule.json"), "utf8")).toBe(before);
  for (const enabled of ["true", 1, null, undefined])
    await expect(store.setEnabled(saved.id, enabled)).rejects.toMatchObject({ code: "invalid" });
  await fs.writeFile(join(folder(saved.id), "schedule.json"), "{}");
  await expect(store.update(saved.id, scheduleInput())).rejects.toMatchObject({ code: "invalid" });
  await expect(store.setEnabled(saved.id, false)).rejects.toMatchObject({ code: "invalid" });
});
it.each([null, undefined, "", "../outside", "/absolute", "a/b", "A", "a--b", "a".repeat(65)])(
  "refuses invalid ids: %j",
  async (id) => {
    for (const operation of [
      () => store.update(id, scheduleInput()),
      () => store.setEnabled(id, false),
      () => store.delete(id),
      () => store.listRuns(id),
    ]) {
      await expect(operation()).rejects.toMatchObject({ code: "invalid" });
    }
  },
);
it.each(["schedules", "item", "file", "runs"])(
  "refuses symlinks at the %s boundary",
  async (boundary) => {
    const saved = await store.create(scheduleInput());
    const path =
      boundary === "schedules"
        ? join(root, "schedules")
        : boundary === "item"
          ? folder(saved.id)
          : join(folder(saved.id), boundary === "file" ? "schedule.json" : "runs");
    const target = join(root, "original");
    await fs.rename(path, target);
    await fs.symlink(target, path);
    if (boundary === "runs") {
      await expect(store.listRuns(saved.id)).rejects.toMatchObject({ code: "storage" });
    } else {
      await expect(store.update(saved.id, scheduleInput())).rejects.toMatchObject({
        code: "storage",
      });
      await expect(store.setEnabled(saved.id, false)).rejects.toMatchObject({ code: "storage" });
      if (boundary !== "file") {
        await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "storage" });
        await expect(store.listRuns(saved.id)).rejects.toMatchObject({ code: "storage" });
      }
      if (boundary === "schedules")
        await expect(store.list()).rejects.toMatchObject({ code: "storage" });
      else expect(await store.list()).toEqual([]);
    }
    expect(await fs.readlink(path)).toBe(target);
  },
);
it.each(["write", "rename"])(
  "keeps the original schedule and cleans temporary files after a failed %s",
  async (kind) => {
    const saved = await store.create(scheduleInput());
    const path = join(folder(saved.id), "schedule.json");
    const before = await fs.readFile(path, "utf8");
    if (kind === "write") {
      const write = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
        await write(args[0], "Partial");
        throw new Error("Write failed");
      });
    } else vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Rename failed"));
    await expect(store.update(saved.id, scheduleInput({ name: "Changed" }))).rejects.toThrow();
    expect(await fs.readFile(path, "utf8")).toBe(before);
    expect(await fs.readdir(join(root, "schedules"))).toEqual([saved.id]);
    expect(await store.list()).toEqual([saved]);
    expect((await store.update(saved.id, scheduleInput({ name: "Retry" }))).name).toBe("Retry");
  },
);
it("sweeps interrupted files and folders without touching symlinks or saved runs", async () => {
  const saved = await store.create(scheduleInput());
  await fs.writeFile(join(root, "schedules", TEMP_PREFIX + "file"), "partial");
  await fs.mkdir(join(root, "schedules", TEMP_PREFIX + "folder"));
  await fs.symlink(folder(saved.id), join(root, "schedules", TEMP_PREFIX + "link"));
  await store.initialize();
  expect(await fs.readdir(join(root, "schedules"))).toEqual([TEMP_PREFIX + "link", saved.id]);
  expect(await store.list()).toEqual([saved]);
});
it("queues toggle and deletion behind writes and deletes the entire runs folder", async () => {
  const saved = await store.create(scheduleInput());
  await fs.writeFile(join(folder(saved.id), "runs", "run.json"), JSON.stringify(scheduleRun()));
  const started = deferred();
  const pause = deferred();
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    started.resolve();
    await pause.promise;
    return write(...args);
  });
  const update = store.update(saved.id, scheduleInput({ prompt: "Changed task" }));
  await started.promise;
  const toggle = store.setEnabled(saved.id, false);
  const list = store.list();
  const remove = store.delete(saved.id);
  pause.resolve();
  expect(await toggle).toEqual({
    ...(await update),
    enabled: false,
    updatedAt: expect.any(String),
  });
  expect(await list).toEqual([await toggle]);
  await remove;
  expect(await fs.readdir(join(root, "schedules"))).toEqual([]);
  await expect(fs.stat(join(folder(saved.id), "runs"))).rejects.toMatchObject({ code: "ENOENT" });
  await store.delete(saved.id);
});
it("keeps schedules and runs when clearing session history through Settings IPC", async () => {
  const saved = await store.create(scheduleInput());
  const path = join(folder(saved.id), "runs", "run.json");
  await fs.writeFile(path, JSON.stringify(scheduleRun()));
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Hello",
  });
  const f = ipcFixture({ sessions, sessionRunner: fakeSessionRunner() });
  expect(await f.invoke("sessions:clear")).toEqual({ ok: true, value: undefined });
  expect(await sessions.list()).toEqual([]);
  expect(await store.list()).toEqual([saved]);
  expect(await store.listRuns(saved.id)).toEqual([scheduleRun()]);
});
it("does not change schedule references when an agent or project is deleted", async () => {
  const agents = new AgentFileStore(root, fakeKeychain(), join(root, "home"));
  await agents.initialize();
  const agent = await agents.save(draft());
  const projects = new ProjectFileStore(root, (id) => agents.has(id));
  await projects.initialize();
  const project = await projects.create({ name: "Project", type: "code" });
  const saved = await store.create(scheduleInput({ agentId: agent.id, projectId: project.id }));
  await agents.delete(agent.id);
  await projects.delete(project.id);
  expect(await store.list()).toEqual([saved]);
});
it("loads valid run files newest first, skips invalid JSON, fields, links, directories and temp files", async () => {
  const saved = await store.create(scheduleInput());
  const runs = join(folder(saved.id), "runs");
  const older = scheduleRun({
    id: "older",
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "skipped",
    reason: "Busy",
  });
  const newer = scheduleRun({ id: "newer", status: "failed", error: "Failed" });
  await fs.writeFile(join(runs, "a.json"), JSON.stringify(older));
  await fs.writeFile(join(runs, "z.json"), JSON.stringify(newer));
  await fs.writeFile(join(runs, "broken.json"), "{");
  await fs.writeFile(join(runs, "invalid.json"), JSON.stringify({ ...older, status: "pending" }));
  await fs.writeFile(join(runs, "invalid-utf8.json"), Buffer.from([0xff]));
  await fs.writeFile(join(runs, ".tmp-run.json"), JSON.stringify(scheduleRun()));
  await fs.mkdir(join(runs, "folder.json"));
  await fs.symlink(join(runs, "a.json"), join(runs, "link.json"));
  await fs.writeFile(join(runs, "notes.txt"), "Notes");
  expect(await store.listRuns(saved.id)).toEqual([newer, older]);
  expect(await store.listRuns("missing")).toEqual([]);
  await fs.rm(runs, { recursive: true });
  expect(await store.listRuns(saved.id)).toEqual([]);
});
it("uses bounded no-follow reads and caps the total bytes including invalid files", async () => {
  const saved = await store.create(scheduleInput());
  const runs = join(folder(saved.id), "runs");
  const maxRunFileBytes = 1024;
  const maxRunsBytes = 4096;
  store = new ScheduleFileStore(root, { maxRunFileBytes, maxRunsBytes });
  for (let index = 0; index < 8; index++) {
    const content = index === 7 ? "{" : JSON.stringify(scheduleRun({ id: `run-${index}` }));
    await fs.writeFile(join(runs, `run-${index}.json`), content.padEnd(maxRunFileBytes, " "));
  }
  await fs.writeFile(join(runs, "too-large.json"), "x".repeat(maxRunFileBytes + 1));
  const open = fs.open.bind(fs);
  let total = 0;
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    expect(args[1]).toBe(constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const handle = await open(...args);
    const read = handle.read.bind(handle);
    vi.spyOn(handle, "read").mockImplementation((async (...args: Parameters<typeof read>) => {
      const result = await read(...args);
      total += result.bytesRead;
      return result;
    }) as typeof handle.read);
    return handle;
  });
  const results = await store.listRuns(saved.id);
  expect(results.map((run) => run.id)).toEqual(["run-5", "run-6"]);
  expect(total).toBe(3 * maxRunFileBytes);
  expect(total).toBeLessThanOrEqual(maxRunsBytes);
});

it("excludes the reserved new folder from the schedule list", async () => {
  const saved = await store.create(scheduleInput());
  await fs.cp(folder(saved.id), folder("new"), { recursive: true });
  expect(await store.list()).toEqual([saved]);
});
it("spends a small run budget newest first using timestamp filenames", async () => {
  store = new ScheduleFileStore(root, { maxRunFileBytes: 1024, maxRunsBytes: 4096 });
  const saved = await store.create(scheduleInput());
  const runs = [];
  for (let day = 10; day <= 15; day++) {
    const run = scheduleRun({ id: `run-${day}`, startedAt: `2026-12-${day}T12:00:00.000Z` });
    runs.push(run);
    await fs.writeFile(
      join(folder(saved.id), "runs", `202612${day}T120000000Z-run.json`),
      JSON.stringify(run).padEnd(1000, " "),
    );
  }
  expect(await store.listRuns(saved.id)).toEqual(runs.slice(2).reverse());
});
it("keeps only the newest parsed run for each id", async () => {
  const saved = await store.create(scheduleInput());
  const newest = scheduleRun({ response: "Latest result" });
  const older = scheduleRun({ startedAt: "2026-01-01T00:00:00.000Z" });
  const another = scheduleRun({ id: "another" });
  for (const [name, run] of [
    ["a", newest],
    ["z", older],
    ["b", another],
  ] as const) {
    await fs.writeFile(join(folder(saved.id), "runs", `${name}.json`), JSON.stringify(run));
  }
  expect(await store.listRuns(saved.id)).toEqual([another, newest]);
});
it.each([
  ["ran", "response"],
  ["failed", "error"],
  ["skipped", "reason"],
] as const)("skips %s runs missing their %s field", async (status, key) => {
  const saved = await store.create(scheduleInput());
  const valid = scheduleRun({ status, [key]: "Result" });
  await fs.writeFile(join(folder(saved.id), "runs", "valid.json"), JSON.stringify(valid));
  await fs.writeFile(
    join(folder(saved.id), "runs", "invalid.json"),
    JSON.stringify({ ...valid, id: "invalid", [key]: undefined }),
  );
  expect(await store.listRuns(saved.id)).toEqual([valid]);
});

it("writes runs atomically with sortable UTC filenames and retains the newest 200", async () => {
  const saved = await store.create(scheduleInput());
  const runs = join(folder(saved.id), "runs");
  const rename = vi.spyOn(fs, "rename");
  const write = vi.spyOn(fs, "writeFile");
  for (let index = 0; index < 203; index++) {
    const startedAt = new Date(Date.parse(scheduleDate) + index * 60_000).toISOString();
    await store.writeRun(
      saved.id,
      scheduleRun({ id: `run-${index}`, startedAt, sessionId: "session-one" }),
      saved.createdAt,
    );
  }
  const names = (await fs.readdir(runs)).sort();
  expect(names).toHaveLength(200);
  expect(names.every((name) => /^\d{8}T\d{9}Z-[a-z0-9-]+\.json$/.test(name))).toBe(true);
  expect(names[0]).toMatch(/^20261216T120300000Z-/);
  expect(names.at(-1)).toMatch(/^20261216T152200000Z-/);
  expect(rename).toHaveBeenCalledWith(
    expect.stringContaining(".tmp-"),
    expect.stringContaining("/runs/"),
  );
  expect(write).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), expect.any(String), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  expect((await store.listRuns(saved.id)).map((run) => run.id)).toEqual(
    Array.from({ length: 200 }, (_, i) => `run-${202 - i}`),
  );
});
it.each(["schedule", "runs", "file"])("refuses run writes through a linked %s", async (kind) => {
  const saved = await store.create(scheduleInput());
  const path =
    kind === "schedule"
      ? folder(saved.id)
      : join(folder(saved.id), kind === "file" ? "schedule.json" : "runs");
  const target = join(root, "target");
  await fs.rename(path, target);
  await fs.symlink(target, path);
  await expect(store.writeRun(saved.id, scheduleRun(), saved.createdAt)).rejects.toMatchObject({
    code: "storage",
  });
  expect(await fs.readlink(path)).toBe(target);
});
it("refuses a colliding run symlink without modifying its target", async () => {
  const saved = await store.create(scheduleInput());
  const target = join(root, "target");
  await fs.writeFile(target, "private");
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (...args) => {
    if (String(args[1]).includes("/runs/")) await fs.symlink(target, args[1]);
    return rename(...args);
  });
  await store.writeRun(saved.id, scheduleRun(), saved.createdAt);
  expect(await fs.readFile(target, "utf8")).toBe("private");
  expect(await store.listRuns(saved.id)).toEqual([scheduleRun()]);
});
it("never recreates a deleted schedule, including a new schedule with the same slug", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(scheduleDate);
  const saved = await store.create(scheduleInput());
  await store.delete(saved.id);
  expect(await store.writeRun(saved.id, scheduleRun(), saved.createdAt)).toBe(false);
  expect(await fs.readdir(join(root, "schedules"))).toEqual([]);
  vi.setSystemTime("2026-12-17T00:00:00.000Z");
  const replacement = await store.create(scheduleInput());
  expect(replacement.id).toBe(saved.id);
  expect(await store.writeRun(saved.id, scheduleRun(), saved.createdAt)).toBe(false);
  expect(await store.listRuns(saved.id)).toEqual([]);
});
it("validates optional session IDs and preserves the existing reply cap", async () => {
  const saved = await store.create(scheduleInput());
  for (const sessionId of ["../bad", "", "A", "bad_id"]) {
    await expect(
      store.writeRun(saved.id, scheduleRun({ sessionId }), saved.createdAt),
    ).rejects.toMatchObject({ code: "invalid" });
  }
  await expect(
    store.writeRun(saved.id, scheduleRun({ response: "x".repeat(200_001) }), saved.createdAt),
  ).rejects.toMatchObject({ code: "invalid" });
  const run = scheduleRun({ response: "x".repeat(200_000), sessionId: "valid-session-2" });
  await store.writeRun(saved.id, run, saved.createdAt);
  expect(await store.listRuns(saved.id)).toEqual([run]);
});
it("preserves history after a failed atomic run write", async () => {
  const saved = await store.create(scheduleInput());
  await store.writeRun(saved.id, scheduleRun(), saved.createdAt);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("failure"));
  await expect(
    store.writeRun(saved.id, scheduleRun({ id: "second" }), saved.createdAt),
  ).rejects.toThrow();
  expect(await store.listRuns(saved.id)).toEqual([scheduleRun()]);
  expect(await fs.readdir(join(root, "schedules"))).toEqual([saved.id]);
});
it("preserves the complete runner reply without trimming its formatting", async () => {
  const saved = await store.create(scheduleInput());
  const response = "  Indented reply\n\tSecond line\n";
  await store.writeRun(saved.id, scheduleRun({ response }), saved.createdAt);
  expect((await store.listRuns(saved.id))[0].response).toBe(response);
});
