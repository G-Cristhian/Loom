import type { ScheduleInput, ScheduleRun } from "../src/schedules/schedule.js";

export const scheduleDate = "2026-12-16T12:00:00.000Z";
export function scheduleInput(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    name: "Daily review",
    agentId: "ada",
    prompt: "Review the changes.",
    enabled: true,
    trigger: { kind: "interval", every: 1, unit: "days" },
    ...overrides,
  };
}
export function scheduleRun(overrides: Partial<ScheduleRun> = {}): ScheduleRun {
  return {
    id: "run-one",
    startedAt: scheduleDate,
    status: "ran",
    prompt: "Review the changes.",
    response: "All clear.",
    ...overrides,
  };
}
