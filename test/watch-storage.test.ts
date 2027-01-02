import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { normalizeSchedule, normalizeScheduleRun } from "../src/schedules/schedule-validation.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { scheduleSlots } from "../src/schedules/slots.js";
import { triggerSummary } from "../src/schedules/trigger-summary.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-watch-storage-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
it("trims watch triggers and stores missing folders in the existing schedule file", async () => {
  const store = new ScheduleFileStore(root);
  await store.initialize();
  const folder = join(root, "not-created");
  const saved = await store.create(
    scheduleInput({ trigger: { kind: "watch", folder: ` ${folder} `, pattern: " *.pdf " } }),
  );
  expect(saved.trigger).toEqual({ kind: "watch", folder, pattern: "*.pdf" });
  expect((await new ScheduleFileStore(root).get(saved.id))?.trigger).toEqual(saved.trigger);
  for (const pattern of [undefined, "", "   "]) {
    expect(
      normalizeSchedule(scheduleInput({ trigger: { kind: "watch", folder, pattern } })).trigger,
    ).toEqual({ kind: "watch", folder });
  }
  expect(scheduleSlots(saved, 0, Date.now())).toEqual({ count: 0, capped: false });
});
it.each([
  "relative",
  "C:relative",
  "\\relative",
  "",
  " ",
  "/a\n",
  "/a\0",
  "/a\x7f",
  "/a\u0080",
  "/" + "a".repeat(4096),
  null,
  2,
])("rejects folder %j", (folder) => {
  expect(() =>
    normalizeSchedule({ ...scheduleInput(), trigger: { kind: "watch", folder } }),
  ).toThrow();
});
it.each(["a/b", "a\\b", "a\n", "a\0", "a\x7f", "a".repeat(201), null, 2])(
  "rejects pattern %j",
  (pattern) => {
    expect(() =>
      normalizeSchedule({ ...scheduleInput(), trigger: { kind: "watch", folder: root, pattern } }),
    ).toThrow();
  },
);
it("accepts absolute path styles and length limits", () => {
  for (const folder of [
    "/",
    "/" + "a".repeat(4095),
    "C:\\Inbox",
    "C:/Inbox",
    "\\\\server\\share",
  ]) {
    expect(
      normalizeSchedule(
        scheduleInput({ trigger: { kind: "watch", folder, pattern: "a".repeat(200) } }),
      ).trigger,
    ).toEqual({ kind: "watch", folder, pattern: "a".repeat(200) });
  }
});
it("validates full run paths and preserves file-name whitespace", () => {
  const file = join(root, "new file ");
  expect(normalizeScheduleRun(scheduleRun({ file }))).toEqual(scheduleRun({ file }));
  for (const file of [
    "relative",
    " /tmp/leading-space",
    "",
    null,
    2,
    "/a\n",
    "/a\0",
    "/" + "a".repeat(4096),
  ]) {
    expect(() => normalizeScheduleRun({ ...scheduleRun(), file })).toThrow();
  }
  expect(normalizeScheduleRun(scheduleRun())).toEqual(scheduleRun());
});
it("round trips new runs and loads older schedules and runs unchanged", async () => {
  const store = new ScheduleFileStore(root);
  await store.initialize();
  const saved = await store.create(scheduleInput());
  const old = scheduleRun();
  const next = scheduleRun({ id: "new", file: join(root, "new.pdf") });
  await store.writeRun(saved.id, old, saved.createdAt);
  await store.writeRun(saved.id, next, saved.createdAt);
  const reopened = new ScheduleFileStore(root);
  expect(await reopened.get(saved.id)).toEqual(saved);
  expect(await reopened.listRuns(saved.id)).toEqual(expect.arrayContaining([old, next]));
});
it("keeps legacy state unchanged and caps seen names by dropping the oldest", async () => {
  const store = new SchedulerStateStore(root);
  await store.initialize();
  await fs.writeFile(join(root, "scheduler.json"), JSON.stringify({ lastTick: scheduleDate }));
  expect(await store.get()).toEqual({ lastTick: scheduleDate, skips: {} });
  const seen = Array.from({ length: 10002 }, (_, i) => `${i}.pdf`);
  await store.set({
    lastTick: scheduleDate,
    skips: {},
    watches: { review: { seen }, empty: { seen: [] } },
  });
  expect(await new SchedulerStateStore(root).get()).toEqual({
    lastTick: scheduleDate,
    skips: {},
    watches: { review: { seen: seen.slice(2) }, empty: { seen: [] } },
  });
});
it("isolates corrupt seen entries without discarding valid watches or skips", async () => {
  const good = { seen: ["valid.pdf"] };
  await fs.writeFile(
    join(root, "scheduler.json"),
    JSON.stringify({
      lastTick: scheduleDate,
      watches: {
        good,
        "../escape": good,
        missing: {},
        wrong: { seen: "file" },
        invalid: { seen: ["a/b"] },
        control: { seen: ["a\n"] },
      },
    }),
  );
  expect(await new SchedulerStateStore(root).get()).toEqual({
    lastTick: scheduleDate,
    skips: {},
    watches: { good },
  });
});
it("summarizes folder names and patterns without cron parsing", () => {
  const cron = () => {
    throw new Error("not cron");
  };
  expect(triggerSummary({ kind: "watch", folder: "/tmp/Inbox/" }, cron)).toBe(
    "When a new file appears in Inbox",
  );
  expect(triggerSummary({ kind: "watch", folder: "C:\\Inbox", pattern: "*.pdf" }, cron)).toBe(
    "When a new file appears in Inbox matching *.pdf",
  );
});
