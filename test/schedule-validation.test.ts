import { expect, it } from "vitest";
import { MAX_REPLY_TEXT } from "../src/sessions/session.js";
import {
  MAX_OUTPUT_ERROR,
  MAX_SCHEDULE_NAME,
  MAX_SCHEDULE_PROMPT,
} from "../src/schedules/schedule.js";
import {
  normalizeSchedule,
  normalizeSavedSchedule,
  normalizeScheduleRun,
  outputFilePath,
} from "../src/schedules/schedule-validation.js";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";

const invalid = { code: "invalid" };
it("normalizes names, preserves prompt text and accepts deleted references", () => {
  expect(
    normalizeSchedule(
      scheduleInput({
        name: "  Review  ",
        prompt: "  Task\n",
        agentId: "deleted",
        projectId: "missing",
      }),
    ),
  ).toEqual(
    scheduleInput({ name: "Review", prompt: "  Task\n", agentId: "deleted", projectId: "missing" }),
  );
  expect(
    normalizeSchedule(
      scheduleInput({ trigger: { kind: "cron", expression: "  0\t9  *\t JAN MON  " } }),
    ).trigger,
  ).toEqual({ kind: "cron", expression: "0 9 * JAN MON" });
});
it.each([null, undefined, [], "schedule", 1, true, {}])("rejects schedule shape %j", (input) => {
  expect(() => normalizeSchedule(input)).toThrowError(expect.objectContaining(invalid));
});
const badFields: [string, unknown][] = [
  ...[
    undefined,
    null,
    42,
    [],
    {},
    "",
    " ",
    "a\n",
    "a\u0000",
    "a".repeat(MAX_SCHEDULE_NAME + 1),
  ].map((v): [string, unknown] => ["name", v]),
  ...[undefined, null, "", " ", 42, [], {}, "x".repeat(MAX_SCHEDULE_PROMPT + 1)].map(
    (v): [string, unknown] => ["prompt", v],
  ),
  ...[undefined, null, "", "../ada", "Ada", "a--b", "a/", 1, {}, "a".repeat(65)].map(
    (v): [string, unknown] => ["agentId", v],
  ),
  ...[null, "", "../project", "Project", 1, {}, "a".repeat(65)].map((v): [string, unknown] => [
    "projectId",
    v,
  ]),
  ...[undefined, null, 0, 1, "true", {}, []].map((v): [string, unknown] => ["enabled", v]),
  ...[
    undefined,
    null,
    [],
    {},
    "interval",
    { kind: "timer" },
    { kind: "interval", every: 1 },
    { kind: "cron" },
    { kind: "cron", expression: 3 },
    { kind: "cron", expression: "* * * * *", extra: true },
  ].map((v): [string, unknown] => ["trigger", v]),
  ["createdAt", scheduleDate],
  ["updatedAt", scheduleDate],
  ["templateId", "review.md"],
  ["unknown", true],
];
it.each(badFields)("rejects invalid input field %s: %j", (key, value) => {
  expect(() => normalizeSchedule({ ...scheduleInput(), [key]: value })).toThrowError(
    expect.objectContaining(invalid),
  );
});
it.each([0, -1, 1000, 1.1, NaN, Infinity, "1", null, undefined])(
  "rejects interval every %j",
  (every) => {
    expect(() =>
      normalizeSchedule({
        ...scheduleInput(),
        trigger: { kind: "interval", every, unit: "hours" },
      }),
    ).toThrowError(expect.objectContaining(invalid));
  },
);
it.each([null, undefined, "hour", "seconds", 1])("rejects interval unit %j", (unit) => {
  expect(() =>
    normalizeSchedule({ ...scheduleInput(), trigger: { kind: "interval", every: 1, unit } }),
  ).toThrowError(expect.objectContaining(invalid));
});
it("accepts the limits and requires canonical dates on disk", () => {
  const input = scheduleInput({
    name: "a".repeat(MAX_SCHEDULE_NAME),
    prompt: "x".repeat(MAX_SCHEDULE_PROMPT),
    trigger: { kind: "interval", every: 999, unit: "minutes" },
  });
  expect(normalizeSchedule(input)).toEqual(input);
  expect(
    normalizeSavedSchedule({ ...input, createdAt: scheduleDate, updatedAt: scheduleDate }),
  ).toEqual({ ...input, createdAt: scheduleDate, updatedAt: scheduleDate });
});
it.each(["createdAt", "updatedAt"])("rejects every invalid saved %s", (key) => {
  for (const value of [
    undefined,
    null,
    42,
    "yesterday",
    "2026-12-16",
    "2026-12-16T12:00:00Z",
    "2026-02-30T00:00:00.000Z",
  ]) {
    expect(() =>
      normalizeSavedSchedule({
        ...scheduleInput(),
        createdAt: scheduleDate,
        updatedAt: scheduleDate,
        [key]: value,
      }),
    ).toThrowError(expect.objectContaining(invalid));
  }
});
it.each([
  ["name", ""],
  ["unknown", true],
])("validates saved schedule field %s: %j", (key, value) => {
  expect(() =>
    normalizeSavedSchedule({
      ...scheduleInput(),
      createdAt: scheduleDate,
      updatedAt: scheduleDate,
      [key]: value,
    }),
  ).toThrowError(expect.objectContaining(invalid));
});
it.each([null, undefined, [], 1, {}, "run"])("rejects run shape %j", (run) => {
  expect(() => normalizeScheduleRun(run)).toThrowError(expect.objectContaining(invalid));
});
it.each([
  ["id", "../run"],
  ["id", undefined],
  ["id", 1],
  ["startedAt", undefined],
  ["startedAt", "today"],
  ["startedAt", 1],
  ["finishedAt", null],
  ["finishedAt", "2026-12-16"],
  ["finishedAt", 1],
  ["status", undefined],
  ["status", "running"],
  ["status", 1],
  ["prompt", null],
  ["prompt", " "],
  ["prompt", 1],
  ["prompt", "x".repeat(MAX_SCHEDULE_PROMPT + 1)],
  ["response", null],
  ["response", {}],
  ["response", "x".repeat(MAX_REPLY_TEXT + 1)],
  ["error", null],
  ["error", []],
  ["error", "x".repeat(MAX_SCHEDULE_PROMPT + 1)],
  ["reason", null],
  ["reason", false],
  ["reason", "x".repeat(MAX_SCHEDULE_PROMPT + 1)],
  ["extra", "ignored"],
])("validates run field %s", (key, value) => {
  expect(() => normalizeScheduleRun({ ...scheduleRun(), [key as string]: value })).toThrowError(
    expect.objectContaining(invalid),
  );
});
it.each([
  ["ran", "response"],
  ["failed", "error"],
  ["skipped", "reason"],
] as const)(
  "requires non-empty %s output in %s while keeping other fields optional",
  (status, key) => {
    const run = { id: "run", status, startedAt: scheduleDate, prompt: "Task", [key]: "Result" };
    expect(normalizeScheduleRun(run)).toEqual(run);
    for (const value of [undefined, "", " ", "\t\n"]) {
      expect(() => normalizeScheduleRun({ ...run, [key]: value })).toThrowError(
        expect.objectContaining(invalid),
      );
    }
    const complete = {
      ...run,
      finishedAt: scheduleDate,
      response: "Response",
      error: "Error",
      reason: "Busy",
    };
    expect(normalizeScheduleRun(complete)).toEqual(complete);
  },
);

it.each(["ran", "skipped", "failed"] as const)(
  "accepts optional manual trigger for %s runs",
  (status) => {
    const run = scheduleRun({ status, reason: "Skipped", error: "Failed" });
    expect(normalizeScheduleRun(run)).toEqual(run);
    expect(normalizeScheduleRun({ ...run, trigger: "manual" })).toEqual({
      ...run,
      trigger: "manual",
    });
  },
);
it.each(["scheduled", "Manual", "", null, 1, true, {}, []])(
  "rejects invalid run trigger %j",
  (trigger) => {
    expect(() => normalizeScheduleRun({ ...scheduleRun(), trigger })).toThrowError(
      expect.objectContaining(invalid),
    );
  },
);

it("round trips output independently and drops disabled settings while loading old files", () => {
  for (const output of [
    undefined,
    {},
    { file: "" },
    { notify: false },
    { file: "", notify: false },
  ]) {
    expect(normalizeSchedule(scheduleInput({ output }))).toEqual(scheduleInput());
  }
  for (const output of [
    { file: "notes/log.md" },
    { notify: true },
    { file: "notes/log.md", notify: true },
  ]) {
    const input = scheduleInput({ output });
    expect(normalizeSchedule(input)).toEqual(input);
    expect(
      normalizeSavedSchedule({ ...input, createdAt: scheduleDate, updatedAt: scheduleDate }).output,
    ).toEqual(output);
  }
  expect(
    normalizeSchedule(scheduleInput({ output: { file: "notes/log.md", notify: false } })).output,
  ).toEqual({ file: "notes/log.md" });
});
it("trims whole output paths, preserves inner spaces and drops whitespace-only settings", () => {
  const file = " \t notes / daily log.md \r\n";
  expect(outputFilePath(file)).toBe("notes / daily log.md");
  expect(normalizeSchedule(scheduleInput({ output: { file, notify: true } })).output).toEqual({
    file: "notes / daily log.md",
    notify: true,
  });
  for (const file of [" ", "\t\r\n", " \u00a0 "]) {
    expect(
      normalizeSchedule(scheduleInput({ output: { file, notify: false } })),
    ).not.toHaveProperty("output");
    expect(normalizeSchedule(scheduleInput({ output: { file, notify: true } })).output).toEqual({
      notify: true,
    });
  }
});
it.each([
  "/absolute",
  "C:/drive",
  "C:drive",
  "../escape",
  "notes/../escape",
  "notes\\file",
  ".git/log",
  "notes/.git/log",
  "notes/.GIT/log",
  "notes//log",
  "notes/",
  "./log",
  "bad\0path",
  "bad\npath",
  "bad\x7fpath",
  "a".repeat(261),
])("rejects output file %j", (file) => {
  expect(() => normalizeSchedule(scheduleInput({ output: { file } }))).toThrowError(
    expect.objectContaining({ code: "invalid", field: "output.file" }),
  );
});
it.each([
  null,
  [],
  "file",
  { extra: true },
  { file: 5 },
  { notify: "true" },
  { file: "", extra: false },
])("rejects output shape %j", (output) => {
  expect(() => normalizeSchedule({ ...scheduleInput(), output })).toThrow();
});
it("accepts bounded optional output errors and old run files", () => {
  expect(normalizeScheduleRun(scheduleRun())).toEqual(scheduleRun());
  const run = scheduleRun({ outputError: "Couldn't write to notes/log.md" });
  expect(normalizeScheduleRun(run)).toEqual(run);
  expect(
    normalizeScheduleRun(scheduleRun({ outputError: "x".repeat(MAX_OUTPUT_ERROR) })).outputError,
  ).toHaveLength(MAX_OUTPUT_ERROR);
  for (const outputError of [null, {}, false, "", "x".repeat(MAX_OUTPUT_ERROR + 1)]) {
    expect(() => normalizeScheduleRun({ ...run, outputError })).toThrow();
  }
});
