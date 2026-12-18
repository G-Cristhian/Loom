import { expect, it } from "vitest";
import { S } from "../src/strings.js";
import { formatDuration, formatFailureRate } from "../ui/src/usage/usage-format";
import { sortPerformance, summarizePerformance, type PerformanceColumn, type PerformanceRow } from "../ui/src/usage/usage-performance";
import type { UsagePeriod } from "../ui/src/usage/usage-summary";
import { usageDay as day, usageNow as now, usageSession as session } from "./usage-fixtures.js";

const iso = (time: number) => new Date(time).toISOString();
const agents = [{ id: "ada", identity: { name: "Current Ada" } }];
const usage = { tokensIn: 10, tokensOut: 5, model: "fixture" };

it.each<[UsagePeriod, number]>([["today", new Date(now).setHours(0, 0, 0, 0)], ["week", now - 7 * day], ["month", now - 30 * day]])(
  "filters %s runs by user timestamp and tokens by session updatedAt", (period, start) => {
    const sessions = [session({ usage, runs: [start - 1, start, now].map((time, index) => ({ started: iso(time), failed: index === 1, durationMs: index * 1000 })) }),
      session({ id: "old-update", updatedAt: iso(start - 1), usage, runs: [{ started: iso(start), failed: false, durationMs: 6000 }] })];
    expect(summarizePerformance(sessions, period, now, agents)).toEqual([
      { id: "ada", name: "Current Ada", runs: 3, averageDurationMs: 3000, failureRate: 1 / 3, totalTokens: 15 },
    ]);
  },
);

it("includes all run history, averages only available durations including failures and zero, and sums session tokens once", () => {
  const sessions = [session({ usage, runs: [
    { started: "1970-01-01T00:00:00.000Z", failed: false, durationMs: 0 },
    { started: iso(now), failed: true, durationMs: 6000 }, { started: iso(now), failed: true },
  ] }), session({ usage, runs: [{ started: iso(now), failed: false, durationMs: 3000 }] })];
  expect(summarizePerformance(sessions, "all", now, agents)).toEqual([
    { id: "ada", name: "Current Ada", runs: 4, averageDurationMs: 3000, failureRate: 0.5, totalTokens: 30 },
  ]);
});

it("returns missing duration for unanswered runs, supports old sessions without usage, and retains token-only agents", () => {
  const sessions = [session({ runs: [{ started: iso(now), failed: true }] }),
    session({ id: "other", agentId: "gone", agentName: "Deleted", usage })];
  const before = structuredClone(sessions);
  expect(summarizePerformance(sessions, "month", now, agents)).toEqual([
    { id: "ada", name: "Current Ada", runs: 1, failureRate: 1, totalTokens: 0 },
    { id: "gone", name: "Deleted (deleted)", runs: 0, failureRate: 0, totalTokens: 15 },
  ].sort((a, b) => b.totalTokens - a.totalTokens));
  expect(sessions).toEqual(before);
});

it("retains an agent with runs but no session update in the selected period", () => {
  const sessions = [session({ updatedAt: iso(now - 31 * day), runs: [{ started: iso(now), failed: true }] })];
  expect(summarizePerformance(sessions, "today", now, [])).toEqual([
    { id: "ada", name: "Saved Ada (deleted)", runs: 1, failureRate: 1, totalTokens: 0 },
  ]);
});

it("returns no rows for an empty period", () => {
  expect(summarizePerformance([], "all", now, [])).toEqual([]);
  expect(summarizePerformance([session({ updatedAt: iso(now - 31 * day), runs: [{ started: iso(now - 31 * day), failed: true }] })], "month", now, [])).toEqual([]);
});

it.each([[0, "0%"], [1 / 3, "33%"], [2 / 3, "67%"], [1 / 8, "13%"], [1, "100%"]])("rounds failure rate %s to %s", (rate, expected) => {
  expect(formatFailureRate(rate)).toBe(expected);
});

it.each<[number | undefined, string]>([[undefined, S.usage.noData], [NaN, S.usage.noData], [-1, S.usage.noData], [0, "0s"],
  [42_000, "42s"], [42_500, "43s"], [60_000, "1m"], [190_000, "3m 10s"], [3_600_000, "1h"], [3_900_000, "1h 5m"], [59_500, "1m"]])(
  "formats duration %s as %s", (duration, expected) => expect(formatDuration(duration)).toBe(expected),
);

const rows: PerformanceRow[] = [
  { id: "b", name: "Beta", runs: 2, averageDurationMs: 2000, failureRate: 0.5, totalTokens: 20 },
  { id: "a", name: "Alpha", runs: 1, averageDurationMs: 1000, failureRate: 0, totalTokens: 10 },
  { id: "c", name: "Gamma", runs: 3, averageDurationMs: 3000, failureRate: 1, totalTokens: 30 },
];
it.each<PerformanceColumn>(["name", "runs", "averageDurationMs", "failureRate", "totalTokens"])("sorts %s in both directions without mutating rows", (column) => {
  expect(sortPerformance(rows, column, "ascending").map((row) => row.id)).toEqual(["a", "b", "c"]);
  expect(sortPerformance(rows, column, "descending").map((row) => row.id)).toEqual(["c", "b", "a"]);
  expect(rows.map((row) => row.id)).toEqual(["b", "a", "c"]);
});

it.each(["ascending", "descending"] as const)("puts absent durations last and breaks ties by name then id when %s", (direction) => {
  const ties: PerformanceRow[] = [{ ...rows[0], id: "last", name: "Zulu", averageDurationMs: undefined },
    { ...rows[0], id: "b", name: "Beta" }, { ...rows[0], id: "a", name: "Alpha" },
    { ...rows[0], id: "a2", name: "Alpha" }, { ...rows[0], id: "none", name: "Aardvark", averageDurationMs: undefined }];
  expect(sortPerformance(ties, "averageDurationMs", direction).map((row) => row.id)).toEqual(["a", "a2", "b", "none", "last"]);
  expect(sortPerformance(ties, "totalTokens", direction).map((row) => row.id)).toEqual(["none", "a", "a2", "b", "last"]);
});
