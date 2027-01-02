import type { PerformanceColumn, PerformanceRow } from "../ui/src/usage/usage-performance";
import type { SessionSummary } from "../src/sessions/session.js";

export const usageNow = new Date(2026, 2, 10, 12, 30, 15, 123).getTime();
export const usageDay = 86_400_000;
export function usageSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "session",
    agentId: "ada",
    agentName: "Saved Ada",
    title: "Hello",
    preview: "Hello",
    createdAt: new Date(usageNow).toISOString(),
    updatedAt: new Date(usageNow).toISOString(),
    runs: [],
    ...overrides,
  };
}

export const performanceRows: PerformanceRow[] = [
  {
    id: "b",
    name: "Beta",
    runs: 2,
    averageDurationMs: 190_000,
    failureRate: 1 / 3,
    totalTokens: 2000,
  },
  { id: "a", name: "Alpha", runs: 4, averageDurationMs: 42_000, failureRate: 1, totalTokens: 1000 },
  {
    id: "c",
    name: "Gamma",
    runs: 1,
    averageDurationMs: 3_900_000,
    failureRate: 0.75,
    totalTokens: 3000,
  },
  {
    id: "d",
    name: "Delta",
    runs: 3,
    averageDurationMs: 10_000,
    failureRate: 0.5,
    totalTokens: 4000,
  },
];
export const performanceSortCases: [PerformanceColumn, string[], string[]][] = [
  ["name", ["Alpha", "Beta", "Delta", "Gamma"], ["Gamma", "Delta", "Beta", "Alpha"]],
  ["runs", ["Gamma", "Beta", "Delta", "Alpha"], ["Alpha", "Delta", "Beta", "Gamma"]],
  ["averageDurationMs", ["Delta", "Alpha", "Beta", "Gamma"], ["Gamma", "Beta", "Alpha", "Delta"]],
  ["failureRate", ["Beta", "Delta", "Gamma", "Alpha"], ["Alpha", "Gamma", "Delta", "Beta"]],
  ["totalTokens", ["Alpha", "Beta", "Gamma", "Delta"], ["Delta", "Gamma", "Beta", "Alpha"]],
];
