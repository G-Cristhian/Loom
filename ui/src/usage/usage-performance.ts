import type { SessionSummary } from "../../../src/sessions/session";
import {
  usageAgentNames,
  usagePeriodStart,
  type UsageAgent,
  type UsagePeriod,
  type UsageRow,
} from "./usage-summary";

export interface PerformanceRow {
  id: string;
  name: string;
  runs: number;
  averageDurationMs?: number;
  failureRate: number;
  totalTokens: number;
}
export type PerformanceColumn =
  "name" | "runs" | "averageDurationMs" | "failureRate" | "totalTokens";
export type SortDirection = "ascending" | "descending";

export function summarizePerformance(
  sessions: readonly SessionSummary[],
  period: UsagePeriod,
  now: number,
  agents: readonly UsageAgent[],
  usageByAgent: readonly UsageRow[],
): PerformanceRow[] {
  const start = usagePeriodStart(period, now);
  const rows = new Map(
    usageByAgent.map((row) => [
      row.id,
      {
        id: row.id,
        name: row.name,
        runs: 0,
        failed: 0,
        durationTotalMs: 0,
        durationCount: 0,
        totalTokens: row.tokensIn + row.tokensOut,
      },
    ]),
  );
  const names = usageAgentNames(sessions, agents);
  for (const session of sessions) {
    for (const run of session.runs) {
      if (period !== "all" && !(Date.parse(run.started) >= start)) continue;
      const row = rows.get(session.agentId) ?? {
        id: session.agentId,
        name: names.get(session.agentId)!,
        runs: 0,
        failed: 0,
        durationTotalMs: 0,
        durationCount: 0,
        totalTokens: 0,
      };
      row.runs += 1;
      if (run.failed) row.failed += 1;
      if (run.durationMs !== undefined && Number.isFinite(run.durationMs) && run.durationMs >= 0) {
        row.durationTotalMs += run.durationMs;
        row.durationCount += 1;
      }
      rows.set(row.id, row);
    }
  }
  return [...rows.values()].map((row) => ({
    id: row.id,
    name: row.name,
    runs: row.runs,
    totalTokens: row.totalTokens,
    failureRate: row.runs ? row.failed / row.runs : 0,
    ...(row.durationCount ? { averageDurationMs: row.durationTotalMs / row.durationCount } : {}),
  }));
}

export function sortPerformance(
  rows: readonly PerformanceRow[],
  column: PerformanceColumn,
  direction: SortDirection,
): PerformanceRow[] {
  const missing = (row: PerformanceRow) =>
    column === "averageDurationMs"
      ? row.runs === 0 || row.averageDurationMs === undefined
      : column === "failureRate" && row.runs === 0;
  return [...rows].sort((a, b) => {
    if (missing(a) || missing(b)) {
      return (
        Number(missing(a)) - Number(missing(b)) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
      );
    }
    const order =
      column === "name" ? a.name.localeCompare(b.name) : (a[column] ?? 0) - (b[column] ?? 0);
    return (
      order * (direction === "ascending" ? 1 : -1) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id)
    );
  });
}
