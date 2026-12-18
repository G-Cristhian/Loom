import { expect, it, vi } from "vitest";
import { scheduleSlots, MINUTE } from "../src/schedules/slots.js";
import type { SavedSchedule } from "../src/schedules/schedule.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

const anchor = Date.parse(scheduleDate);
const saved: SavedSchedule = { ...scheduleInput(), id: "review", createdAt: scheduleDate, updatedAt: scheduleDate };
it.each([["minutes", 1], ["hours", 60], ["days", 1440]] as const)("counts %s from updatedAt floored to the minute", (unit, factor) => {
  const schedule = { ...saved, updatedAt: new Date(anchor + 45_000).toISOString(), trigger: { kind: "interval", every: 2, unit } } as const;
  const step = 2 * factor * MINUTE;
  expect(scheduleSlots(schedule, anchor, anchor + step - 1).count).toBe(0);
  expect(scheduleSlots(schedule, anchor, anchor + 3 * step)).toEqual({ count: 3, capped: false, first: anchor + step, last: anchor + 3 * step });
  expect(scheduleSlots(schedule, anchor + step, anchor + 2 * step).count).toBe(1);
});
it("restarts the clock on edits and never counts before the current version", () => {
  const schedule = { ...saved, updatedAt: new Date(anchor + MINUTE).toISOString(), trigger: { kind: "interval", every: 2, unit: "minutes" } } as const;
  expect(scheduleSlots(schedule, anchor - 100 * MINUTE, anchor + 2 * MINUTE).count).toBe(0);
  expect(scheduleSlots(schedule, anchor, anchor + 3 * MINUTE).count).toBe(1);
});
it("bounds both interval and cron counts", () => {
  for (const trigger of [{ kind: "cron", expression: "* * * * *" }, { kind: "interval", every: 1, unit: "minutes" }] as const) {
    expect(scheduleSlots({ ...saved, trigger }, anchor, anchor + 30_000 * MINUTE)).toMatchObject({ count: 10_000, capped: true });
  }
});
it("matches cron on real minute boundaries, once per minute", () => {
  const schedule = { ...saved, trigger: { kind: "cron", expression: "*/2 * * * *" } } as const;
  expect(scheduleSlots(schedule, anchor, anchor + 4 * MINUTE + 999)).toEqual({ count: 2, capped: false, first: anchor + 2 * MINUTE, last: anchor + 4 * MINUTE });
  expect(scheduleSlots(schedule, anchor + 4 * MINUTE, anchor + 4 * MINUTE + 50_000).count).toBe(0);
});
it("handles DST by evaluating actual local wall-clock minutes", () => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  try {
    expect(new Date("2026-11-01T08:30:00.000Z").getHours()).toBe(1);
    expect(new Date("2026-11-01T09:30:00.000Z").getHours()).toBe(1);
    const fall = { ...saved, updatedAt: "2026-10-01T00:00:00.000Z", trigger: { kind: "cron", expression: "30 1 * * *" } } as const;
    expect(scheduleSlots(fall, Date.parse("2026-11-01T07:00:00Z"), Date.parse("2026-11-01T11:00:00Z")))
      .toEqual({ count: 2, capped: false, first: Date.parse("2026-11-01T08:30:00Z"), last: Date.parse("2026-11-01T09:30:00Z") });
    const spring = { ...saved, updatedAt: "2026-03-01T00:00:00.000Z", trigger: { kind: "cron", expression: "30 2 * * *" } } as const;
    expect(scheduleSlots(spring, Date.parse("2026-03-08T08:00:00Z"), Date.parse("2026-03-08T12:00:00Z")).count).toBe(0);
  } finally { vi.unstubAllEnvs(); }
});
it("counts sparse cron dates across years and rejects impossible calendar dates", () => {
  const schedule = { ...saved, updatedAt: "2000-01-01T00:00:00.000Z", trigger: { kind: "cron", expression: "0 12 29 FEB *" } } as const;
  expect(scheduleSlots(schedule, Date.parse(schedule.updatedAt), Date.parse("2026-01-01T00:00:00Z")).count).toBe(7);
  expect(scheduleSlots({ ...schedule, trigger: { kind: "cron", expression: "0 12 31 FEB *" } }, 0, Date.now()).count).toBe(0);
});
