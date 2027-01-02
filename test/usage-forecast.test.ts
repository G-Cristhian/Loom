import { expect, it, vi } from "vitest";
import { forecastUsage } from "../ui/src/usage/usage-forecast";
import { usageDay as day, usageNow as now, usageSession as session } from "./usage-fixtures.js";

const iso = (time: number) => new Date(time).toISOString();
const priced = { tokensIn: 12, tokensOut: 3, model: "fixture", estimatedCost: 14 };
const agents = [{ id: "ada", identity: { name: "Current Ada" } }];

it.each([0, 1, 6, 7 - 1 / day])("has no forecast for %s days of history", (days) => {
  expect(
    forecastUsage([session({ createdAt: iso(now - days * day), usage: priced })], now, agents),
  ).toBeUndefined();
});

it("has no forecast without valid history", () => {
  expect(forecastUsage([], now, [])).toBeUndefined();
  expect(
    forecastUsage([session({ createdAt: "invalid", usage: priced })], now, []),
  ).toBeUndefined();
});

it.each([7, 14, 14.5, 29.5, 30, 45])(
  "uses the shorter of %s days of history and 30 days",
  (days) => {
    const result = forecastUsage(
      [session({ createdAt: iso(now - days * day), usage: priced })],
      now,
      agents,
    )!;
    expect(result.windowDays).toBe(Math.min(days, 30));
    expect(result.byAgent).toEqual([
      { id: "ada", name: "Current Ada", estimatedCost: (14 / Math.min(days, 30)) * 30 },
    ]);
    expect(result.total).toBe(result.byAgent[0].estimatedCost);
  },
);

it("takes history from recorded usage, costs from updatedAt within the window, and excludes future activity", () => {
  const result = forecastUsage(
    [
      session({ id: "history", createdAt: iso(now - 100 * day), updatedAt: iso(now - 31 * day) }),
      ...[now - 30 * day - 1, now - 30 * day, now, now + 1].map((time, index) =>
        session({
          id: `priced-${index}`,
          createdAt: iso(now - 90 * day),
          updatedAt: iso(time),
          usage: priced,
        }),
      ),
    ],
    now,
    agents,
  )!;
  expect(result.windowDays).toBe(30);
  expect(result.total).toBe(28);
  expect(result.missingPrice).toBe(0);
});

it.each([
  [2026, 3, 31],
  [2026, 2, 30],
  [2026, 0, 28],
  [2028, 0, 29],
  [2026, 11, 31],
])("counts next month's days in local time from %i-%i", (year, month, expected) => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  try {
    const localNow = new Date(year, month + 1, 0, 23, 30).getTime();
    const result = forecastUsage(
      [
        session({
          createdAt: iso(localNow - 7 * day),
          updatedAt: iso(localNow),
          usage: { ...priced, estimatedCost: 7 },
        }),
      ],
      localNow,
      [],
    )!;
    expect(result.nextMonthDays).toBe(expected);
    expect(result.total).toBe(expected);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("excludes unpriced usage, counts only unpriced sessions inside the window and retains priced zero", () => {
  const unpriced = { tokensIn: 100, tokensOut: 200, model: "unknown" };
  const result = forecastUsage(
    [
      session({
        id: "history",
        createdAt: iso(now - 60 * day),
        updatedAt: iso(now - 31 * day),
        usage: unpriced,
      }),
      session({ id: "no-usage" }),
      session({ id: "unpriced-a", usage: unpriced }),
      session({ id: "unpriced-b", usage: unpriced }),
      session({
        id: "zero",
        agentId: "zero",
        agentName: "Zero",
        usage: { ...priced, estimatedCost: 0 },
      }),
      session({ id: "priced", usage: priced }),
    ],
    now,
    agents,
  )!;
  expect(result.missingPrice).toBe(2);
  expect(result.byAgent.map((row) => [row.id, row.estimatedCost])).toEqual([
    ["ada", 14],
    ["zero", 0],
  ]);
  expect(result.total).toBe(14);
});

it("keeps no priced usage distinct from zero cost after enough history", () => {
  const result = forecastUsage(
    [
      session({
        createdAt: iso(now - 7 * day),
        usage: { tokensIn: 1, tokensOut: 2, model: "unknown" },
      }),
    ],
    now,
    [],
  )!;
  expect(result.byAgent).toEqual([]);
  expect(result.total).toBeUndefined();
  expect(result.missingPrice).toBe(1);
});

it("sorts estimates, labels deleted agents using their latest saved name, and sums the total without mutating inputs", () => {
  const sessions = [
    session({
      id: "history",
      createdAt: iso(now - 30 * day),
      updatedAt: iso(now - 30 * day),
      usage: { ...priced, estimatedCost: 0 },
    }),
    session({ id: "a", usage: priced }),
    session({
      id: "old",
      agentId: "gone",
      agentName: "Old",
      updatedAt: iso(now - day),
      usage: { ...priced, estimatedCost: 20 },
    }),
    session({
      id: "new",
      agentId: "gone",
      agentName: "Latest",
      usage: { ...priced, estimatedCost: 10 },
    }),
  ];
  const before = structuredClone(sessions);
  const result = forecastUsage(sessions, now, agents)!;
  expect(result.byAgent).toEqual([
    { id: "gone", name: "Latest (deleted)", estimatedCost: 30 },
    { id: "ada", name: "Current Ada", estimatedCost: 14 },
  ]);
  expect(result.total).toBe(44);
  expect(forecastUsage([...sessions].reverse(), now, agents)).toEqual(result);
  result.byAgent[0].estimatedCost = 999;
  expect(sessions).toEqual(before);
});

it("leaves upgrading users with only two days of recorded usage in the empty state", () => {
  expect(
    forecastUsage(
      [
        session({ id: "old", createdAt: iso(now - 180 * day) }),
        session({ id: "usage", createdAt: iso(now - 2 * day), usage: priced }),
      ],
      now,
      agents,
    ),
  ).toBeUndefined();
  expect(
    forecastUsage([session({ createdAt: iso(now - 180 * day) })], now, agents),
  ).toBeUndefined();
});

it("uses ten days of recorded usage despite older sessions and counts missing usage only inside the window", () => {
  const result = forecastUsage(
    [
      session({
        id: "old-outside",
        createdAt: iso(now - 180 * day),
        updatedAt: iso(now - 10 * day - 1),
      }),
      session({
        id: "old-inside",
        createdAt: iso(now - 180 * day),
        updatedAt: iso(now - 10 * day),
      }),
      session({ id: "new-inside" }),
      session({ id: "future", updatedAt: iso(now + 1) }),
      session({ id: "usage", createdAt: iso(now - 10 * day), usage: priced }),
      session({ id: "unpriced", usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
    ],
    now,
    agents,
  )!;
  expect(result.windowDays).toBe(10);
  expect(result.total).toBe(42);
  expect(result.missingUsage).toBe(2);
  expect(result.missingPrice).toBe(1);
});
