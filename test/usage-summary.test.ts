import { expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { summarizeUsage, type UsagePeriod } from "../ui/src/usage/usage-summary";
import { usageDay, usageNow as now, usageSession as session } from "./usage-fixtures.js";

const agents = [{ id: "ada", identity: { name: "Current Ada" } }];
const projects = [{ id: "app", name: "Current project" }];
const priced = { tokensIn: 12, tokensOut: 3, model: "retired-model", estimatedCost: 0.1 };

it.each<[UsagePeriod, number]>([
  ["today", new Date(2026, 2, 10).getTime()],
  ["week", now - 7 * usageDay],
  ["month", now - 30 * usageDay],
])(
  "includes the start of %s and future activity but excludes a millisecond before the start",
  (period, start) => {
    const sessions = [start - 1, start, now, now + 1].map((time, index) =>
      session({ id: `session-${index}`, updatedAt: new Date(time).toISOString(), usage: priced }),
    );
    const result = summarizeUsage(sessions, period, now, agents, projects);
    expect(result.totals).toEqual({ sessions: 3, tokensIn: 36, tokensOut: 9, estimatedCost: 0.3 });
  },
);

it("includes every session for all time, including old and future timestamps", () => {
  const sessions = [
    "1970-01-01T00:00:00.000Z",
    new Date(now).toISOString(),
    "2099-01-01T00:00:00.000Z",
  ].map((updatedAt) => session({ updatedAt }));
  expect(summarizeUsage(sessions, "all", now, [], []).totals.sessions).toBe(3);
});

it("counts all sessions, only reported tokens, and only stored estimates without repricing", () => {
  const result = summarizeUsage(
    [
      session(),
      session({ usage: { tokensIn: 8, tokensOut: 9, model: "unknown" } }),
      session({ usage: priced }),
    ],
    "month",
    now,
    agents,
    projects,
  );
  const totals = { sessions: 3, tokensIn: 20, tokensOut: 12, estimatedCost: 0.1 };
  expect(result.totals).toEqual(totals);
  expect(result.byAgent).toEqual([{ ...totals, id: "ada", name: "Current Ada" }]);
  expect(result.byProject).toEqual([{ ...totals, id: "", name: "No project" }]);
  expect(result.missingUsage).toBe(1);
  expect(result.missingPrice).toBe(1);
});

it("keeps absent estimates distinct from a reported zero estimate", () => {
  const result = summarizeUsage(
    [
      session({ agentId: "missing" }),
      session({ agentId: "unknown", usage: { tokensIn: 100, tokensOut: 2, model: "unknown" } }),
      session({ agentId: "zero", usage: { ...priced, estimatedCost: 0 } }),
    ],
    "all",
    now,
    [],
    [],
  );
  expect(result.totals.estimatedCost).toBe(0);
  expect(result.byAgent.map((row) => [row.id, row.estimatedCost])).toEqual([
    ["zero", 0],
    ["unknown", undefined],
    ["missing", undefined],
  ]);
  expect(summarizeUsage([session()], "all", now, [], []).totals).not.toHaveProperty(
    "estimatedCost",
  );
});

it.each([
  [[0.1, 0.2], 0.3],
  [[0.1234564, 0.0000004], 0.123457],
  [[0.0000004, 0.0000004], 0.000001],
])("rounds the summed cost to six decimals: %j", (costs, expected) => {
  const result = summarizeUsage(
    costs.map((estimatedCost) => session({ usage: { ...priced, estimatedCost } })),
    "all",
    now,
    agents,
    projects,
  );
  expect(result.totals.estimatedCost).toBe(expected);
  expect(result.byAgent[0].estimatedCost).toBe(expected);
  expect(result.byProject[0].estimatedCost).toBe(expected);
});

it("sorts both breakdowns by estimated cost, tokens, locale name, then id with unpriced rows last", () => {
  const rows = [
    { id: "unpriced-small", name: "A", tokensIn: 1, tokensOut: 0 },
    { id: "unpriced-large", name: "Z", tokensIn: 90_000, tokensOut: 0 },
    { id: "zero", name: "Z", tokensIn: 0, tokensOut: 0, estimatedCost: 0 },
    { id: "same-b", name: "Alpha", tokensIn: 10, tokensOut: 10, estimatedCost: 1 },
    { id: "same-a", name: "Alpha", tokensIn: 10, tokensOut: 10, estimatedCost: 1 },
    { id: "name-last", name: "Zulu", tokensIn: 10, tokensOut: 10, estimatedCost: 1 },
    { id: "tokens", name: "Zulu", tokensIn: 0, tokensOut: 21, estimatedCost: 1 },
    { id: "expensive", name: "Zulu", tokensIn: 0, tokensOut: 0, estimatedCost: 2 },
  ];
  const sessions = rows.map(({ id, tokensIn, tokensOut, estimatedCost }) =>
    session({
      id,
      agentId: id,
      projectId: id,
      usage: {
        tokensIn,
        tokensOut,
        model: "test-model",
        ...(estimatedCost === undefined ? {} : { estimatedCost }),
      },
    }),
  );
  const result = summarizeUsage(
    sessions,
    "all",
    now,
    rows.map(({ id, name }) => ({ id, identity: { name } })),
    rows,
  );
  const expected = [
    "expensive",
    "tokens",
    "same-a",
    "same-b",
    "name-last",
    "zero",
    "unpriced-large",
    "unpriced-small",
  ];
  expect(result.byAgent.map((row) => row.id)).toEqual(expected);
  expect(result.byProject.map((row) => row.id)).toEqual(expected);
});

it("uses current names, merges deleted projects, and keeps the latest saved name per deleted agent", () => {
  const sessions = [
    session({ projectId: "app" }),
    session({
      id: "old",
      agentId: "removed",
      agentName: "Old name",
      projectId: "gone-a",
      updatedAt: new Date(now - usageDay).toISOString(),
    }),
    session({ id: "new", agentId: "removed", agentName: "Latest name", projectId: "gone-b" }),
    session({ id: "none", agentId: "removed-other", agentName: "Other name" }),
  ];
  const result = summarizeUsage(sessions, "all", now, agents, projects);
  expect(result.byAgent.map(({ id, name, sessions }) => ({ id, name, sessions }))).toEqual([
    { id: "ada", name: "Current Ada", sessions: 1 },
    { id: "removed", name: "Latest name (deleted)", sessions: 2 },
    { id: "removed-other", name: "Other name (deleted)", sessions: 1 },
  ]);
  expect(result.byProject.map(({ id, name, sessions }) => [id, name, sessions])).toEqual([
    ["app", "Current project", 1],
    [":deleted", "Deleted project", 2],
    ["", "No project", 1],
  ]);
  expect(summarizeUsage([...sessions].reverse(), "all", now, agents, projects)).toEqual(result);
});

it("counts exclusions within the selected period and returns empty totals for no matching sessions", () => {
  const sessions = [
    session(),
    session({ usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
    session({ updatedAt: new Date(now - 31 * usageDay).toISOString() }),
  ];
  expect(summarizeUsage(sessions, "month", now, [], [])).toMatchObject({
    missingUsage: 1,
    missingPrice: 1,
  });
  expect(summarizeUsage(sessions, "all", now, [], [])).toMatchObject({
    missingUsage: 2,
    missingPrice: 1,
  });
  expect(summarizeUsage([sessions[2]], "today", now, [], [])).toEqual({
    totals: { sessions: 0, tokensIn: 0, tokensOut: 0 },
    byAgent: [],
    byProject: [],
    missingUsage: 0,
    missingPrice: 0,
  });
});

it.each([
  [
    1,
    "1 session has no usage data and isn't in the token or cost figures.",
    "1 session used a model without a price and isn't in the cost figures.",
  ],
  [
    2,
    "2 sessions have no usage data and aren't in the token or cost figures.",
    "2 sessions used a model without a price and aren't in the cost figures.",
  ],
])("pluralizes exclusion notes for %i sessions", (count, usageNote, priceNote) => {
  expect(S.usage.missingUsage(count)).toBe(usageNote);
  expect(S.usage.missingPrice(count)).toBe(priceNote);
});

it("does not mutate inputs or expose them through its result", () => {
  const input = Object.freeze([Object.freeze(session({ usage: Object.freeze({ ...priced }) }))]);
  const result = summarizeUsage(input, "all", now, agents, projects);
  result.byAgent[0].name = "Changed";
  result.byAgent[0].tokensIn = 100;
  expect(summarizeUsage(input, "all", now, agents, projects).byAgent[0]).toMatchObject({
    name: "Current Ada",
    tokensIn: 12,
  });
  expect(input[0].usage).toEqual(priced);
});

it("breaks latest deleted agent name ties by session id regardless of input order", () => {
  const sessions = [
    session({ id: "b", agentName: "Second" }),
    session({ id: "a", agentName: "First" }),
    session({ id: "older", agentName: "Old", updatedAt: new Date(now - usageDay).toISOString() }),
  ];
  const result = summarizeUsage(sessions, "all", now, [], []);
  expect(result.byAgent[0]).toMatchObject({ name: "First (deleted)", sessions: 3 });
  expect(summarizeUsage([...sessions].reverse(), "all", now, [], [])).toEqual(result);
});

it("keeps reserved project groups separate from similarly named real project ids", () => {
  const projects = [
    { id: "deleted", name: "Existing deleted" },
    { id: "no-project", name: "Existing no-project" },
  ];
  const result = summarizeUsage(
    [
      session({ projectId: "deleted" }),
      session({ projectId: "no-project" }),
      session({ projectId: "gone-a" }),
      session({ projectId: "gone-b" }),
      session(),
    ],
    "all",
    now,
    [],
    projects,
  );
  expect(result.byProject.map(({ id, sessions }) => [id, sessions])).toEqual([
    [":deleted", 2],
    ["deleted", 1],
    ["no-project", 1],
    ["", 1],
  ]);
});

it("starts Today at local midnight across the spring-forward DST shift", () => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const midnight = Date.parse("2026-03-08T05:00:00.000Z");
    const afternoon = Date.parse("2026-03-08T16:00:00.000Z");
    expect(new Date(midnight).getHours()).toBe(0);
    expect(new Date(midnight).getTimezoneOffset()).toBe(300);
    expect(new Date(afternoon).getHours()).toBe(12);
    expect(new Date(afternoon).getTimezoneOffset()).toBe(240);
    const sessions = [midnight - 1, midnight, afternoon].map((time, index) =>
      session({
        id: `dst-${index}`,
        updatedAt: new Date(time).toISOString(),
        usage: priced,
      }),
    );
    expect(summarizeUsage(sessions, "today", afternoon, [], []).totals).toEqual({
      sessions: 2,
      tokensIn: 24,
      tokensOut: 6,
      estimatedCost: 0.2,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
