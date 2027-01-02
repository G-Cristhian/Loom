import { expect, it } from "vitest";
import { S } from "../src/strings.js";
import { formatDuration, formatFailureRate } from "../ui/src/usage/usage-format";
import {
  sortPerformance,
  summarizePerformance,
  type PerformanceRow,
} from "../ui/src/usage/usage-performance";
import { summarizeUsage, type UsageAgent, type UsagePeriod } from "../ui/src/usage/usage-summary";
import {
  performanceRows as rows,
  performanceSortCases,
  usageDay as day,
  usageNow as now,
  usageSession as session,
} from "./usage-fixtures.js";

function performance(
  sessions: Parameters<typeof summarizePerformance>[0],
  period: UsagePeriod,
  now: number,
  agents: readonly UsageAgent[],
) {
  return summarizePerformance(
    sessions,
    period,
    now,
    agents,
    summarizeUsage(sessions, period, now, agents, []).byAgent,
  );
}

const iso = (time: number) => new Date(time).toISOString();
const agents = [{ id: "ada", identity: { name: "Current Ada" } }];
const usage = { tokensIn: 10, tokensOut: 5, model: "fixture" };

it.each<[UsagePeriod, number]>([
  ["today", new Date(now).setHours(0, 0, 0, 0)],
  ["week", now - 7 * day],
  ["month", now - 30 * day],
])("filters %s runs by user timestamp and tokens by session updatedAt", (period, start) => {
  const sessions = [
    session({
      usage,
      runs: [start - 1, start, now].map((time, index) => ({
        started: iso(time),
        failed: index === 1,
        durationMs: index * 1000,
      })),
    }),
    session({
      id: "old-update",
      updatedAt: iso(start - 1),
      usage,
      runs: [{ started: iso(start), failed: false, durationMs: 6000 }],
    }),
  ];
  expect(performance(sessions, period, now, agents)).toEqual([
    {
      id: "ada",
      name: "Current Ada",
      runs: 3,
      averageDurationMs: 3000,
      failureRate: 1 / 3,
      totalTokens: 15,
    },
  ]);
});

it("includes all run history, averages only available durations including failures and zero, and sums session tokens once", () => {
  const sessions = [
    session({
      usage,
      runs: [
        { started: "1970-01-01T00:00:00.000Z", failed: false, durationMs: 0 },
        { started: iso(now), failed: true, durationMs: 6000 },
        { started: iso(now), failed: true },
      ],
    }),
    session({ usage, runs: [{ started: iso(now), failed: false, durationMs: 3000 }] }),
  ];
  expect(performance(sessions, "all", now, agents)).toEqual([
    {
      id: "ada",
      name: "Current Ada",
      runs: 4,
      averageDurationMs: 3000,
      failureRate: 0.5,
      totalTokens: 30,
    },
  ]);
});

it("returns missing duration for unanswered runs, supports old sessions without usage, and retains token-only agents", () => {
  const sessions = [
    session({ runs: [{ started: iso(now), failed: true }] }),
    session({ id: "other", agentId: "gone", agentName: "Deleted", usage }),
  ];
  const before = structuredClone(sessions);
  expect(performance(sessions, "month", now, agents)).toEqual(
    [
      { id: "ada", name: "Current Ada", runs: 1, failureRate: 1, totalTokens: 0 },
      { id: "gone", name: "Deleted (deleted)", runs: 0, failureRate: 0, totalTokens: 15 },
    ].sort((a, b) => b.totalTokens - a.totalTokens),
  );
  expect(sessions).toEqual(before);
});

it("retains an agent with runs but no session update in the selected period", () => {
  const sessions = [
    session({ updatedAt: iso(now - 31 * day), runs: [{ started: iso(now), failed: true }] }),
  ];
  expect(performance(sessions, "today", now, [])).toEqual([
    { id: "ada", name: "Saved Ada (deleted)", runs: 1, failureRate: 1, totalTokens: 0 },
  ]);
});

it("returns no rows for an empty period", () => {
  expect(performance([], "all", now, [])).toEqual([]);
  expect(
    performance(
      [
        session({
          updatedAt: iso(now - 31 * day),
          runs: [{ started: iso(now - 31 * day), failed: true }],
        }),
      ],
      "month",
      now,
      [],
    ),
  ).toEqual([]);
});

it.each([
  [0, "0%"],
  [1 / 3, "33%"],
  [2 / 3, "67%"],
  [1 / 8, "13%"],
  [1, "100%"],
])("rounds failure rate %s to %s", (rate, expected) => {
  expect(formatFailureRate(rate)).toBe(expected);
});

it.each<[number | undefined, string]>([
  [undefined, S.usage.noData],
  [NaN, S.usage.noData],
  [-1, S.usage.noData],
  [0, "0s"],
  [333.3333333333333, "333 ms"],
  [42_000, "42s"],
  [42_500, "43s"],
  [60_000, "1m"],
  [190_000, "3m 10s"],
  [3_600_000, "1h"],
  [3_900_000, "1h 5m"],
  [59_500, "1m"],
])("formats duration %s as %s", (duration, expected) =>
  expect(formatDuration(duration)).toBe(expected),
);

it.each(performanceSortCases)(
  "sorts %s in both directions without mutating rows",
  (column, ascending, descending) => {
    expect(sortPerformance(rows, column, "ascending").map((row) => row.name)).toEqual(ascending);
    expect(sortPerformance(rows, column, "descending").map((row) => row.name)).toEqual(descending);
    expect(rows.map((row) => row.id)).toEqual(["b", "a", "c", "d"]);
  },
);

it("uses the supplied usage rows for tokens and names", () => {
  expect(
    summarizePerformance([session({ usage })], "all", now, agents, [
      { id: "ada", name: "Supplied Ada", sessions: 1, tokensIn: 30, tokensOut: 12 },
    ]),
  ).toEqual([{ id: "ada", name: "Supplied Ada", runs: 0, failureRate: 0, totalTokens: 42 }]);
});

it.each<UsagePeriod>(["today", "week", "month", "all"])(
  "includes unparseable starts only for all history (%s)",
  (period) => {
    const result = performance(
      [session({ runs: [{ started: "invalid", failed: true }] })],
      period,
      now,
      agents,
    );
    expect(result[0].runs).toBe(period === "all" ? 1 : 0);
  },
);

it.each(["averageDurationMs", "failureRate"] as const)(
  "sorts token-only rows last for %s in both directions",
  (column) => {
    const withTokens = [
      ...rows,
      { id: "tokens", name: "Aardvark", runs: 0, failureRate: 0, totalTokens: 5000 },
    ];
    const [, ascending, descending] = performanceSortCases.find(([key]) => key === column)!;
    expect(sortPerformance(withTokens, column, "ascending").map((row) => row.name)).toEqual([
      ...ascending,
      "Aardvark",
    ]);
    expect(sortPerformance(withTokens, column, "descending").map((row) => row.name)).toEqual([
      ...descending,
      "Aardvark",
    ]);
  },
);

it.each(["ascending", "descending"] as const)(
  "puts absent durations last and breaks ties by name then id when %s",
  (direction) => {
    const ties: PerformanceRow[] = [
      { ...rows[0], id: "last", name: "Zulu", averageDurationMs: undefined },
      { ...rows[0], id: "b", name: "Beta" },
      { ...rows[0], id: "a", name: "Alpha" },
      { ...rows[0], id: "a2", name: "Alpha" },
      { ...rows[0], id: "none", name: "Aardvark", averageDurationMs: undefined },
    ];
    expect(sortPerformance(ties, "averageDurationMs", direction).map((row) => row.id)).toEqual([
      "a",
      "a2",
      "b",
      "none",
      "last",
    ]);
    expect(sortPerformance(ties, "totalTokens", direction).map((row) => row.id)).toEqual([
      "none",
      "a",
      "a2",
      "b",
      "last",
    ]);
  },
);
