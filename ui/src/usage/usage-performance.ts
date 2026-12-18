import type { SessionSummary } from "../../../src/sessions/session";
import { summarizeUsage, usageAgentNames, usagePeriodStart, type UsageAgent, type UsagePeriod } from "./usage-summary";

export interface PerformanceRow {
  id: string; name: string; runs: number; averageDurationMs?: number; failureRate: number; totalTokens: number;
}
export type PerformanceColumn = "name" | "runs" | "averageDurationMs" | "failureRate" | "totalTokens";
export type SortDirection = "ascending" | "descending";

export function summarizePerformance(sessions: readonly SessionSummary[], period: UsagePeriod, now: number,
  agents: readonly UsageAgent[]): PerformanceRow[] {
  const usage = summarizeUsage(sessions, period, now, agents, []);
  const start = usagePeriodStart(period, now);
  const rows = new Map(usage.byAgent.map((row) => [row.id, {
    id: row.id, name: row.name, runs: 0, failed: 0, durationTotalMs: 0, durationCount: 0,
    totalTokens: row.tokensIn + row.tokensOut,
  }]));
  // A run's start can be in the period even when its session's updatedAt is outside it.
  const names = usageAgentNames(sessions, agents);
  for (const session of sessions) {
    for (const run of session.runs) {
      if (period !== "all" && !(Date.parse(run.started) >= start)) continue;
      const row = rows.get(session.agentId) ?? { id: session.agentId, name: names.get(session.agentId)!,
        runs: 0, failed: 0, durationTotalMs: 0, durationCount: 0, totalTokens: 0 };
      row.runs += 1;
      if (run.failed) row.failed += 1;
      if (run.durationMs !== undefined && Number.isFinite(run.durationMs) && run.durationMs >= 0) {
        row.durationTotalMs += run.durationMs;
        row.durationCount += 1;
      }
      rows.set(row.id, row);
    }
  }
  return [...rows.values()].map((row) => ({ id: row.id, name: row.name, runs: row.runs, totalTokens: row.totalTokens,
    failureRate: row.runs ? row.failed / row.runs : 0,
    ...(row.durationCount ? { averageDurationMs: row.durationTotalMs / row.durationCount } : {}) }));
}

export function sortPerformance(rows: readonly PerformanceRow[], column: PerformanceColumn, direction: SortDirection): PerformanceRow[] {
  return [...rows].sort((a, b) => {
    if (column === "averageDurationMs" && (a[column] === undefined || b[column] === undefined)) {
      return Number(a[column] === undefined) - Number(b[column] === undefined)
        || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    }
    const order = column === "name" ? a.name.localeCompare(b.name) : (a[column] ?? 0) - (b[column] ?? 0);
    return order * (direction === "ascending" ? 1 : -1) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}
