import type { SessionSummary } from "../../../src/sessions/session";
import { usageAgentNames, USAGE_DAY_MS, type UsageAgent } from "./usage-summary";

export interface UsageForecast {
  windowDays: number;
  nextMonthDays: number;
  byAgent: { id: string; name: string; estimatedCost: number }[];
  total?: number;
  missingPrice: number;
  missingUsage: number;
}

export function forecastUsage(
  sessions: readonly SessionSummary[],
  now: number,
  agents: readonly UsageAgent[],
): UsageForecast | undefined {
  let earliest = Infinity;
  for (const session of sessions) {
    if (!session.usage) continue;
    const createdAt = Date.parse(session.createdAt);
    if (Number.isFinite(createdAt)) earliest = Math.min(earliest, createdAt);
  }
  const historyDays = (now - earliest) / USAGE_DAY_MS;
  if (historyDays < 7) return;
  const windowDays = Math.min(30, historyDays);
  const start = now - windowDays * USAGE_DAY_MS;
  const window = sessions.filter((session) => {
    const updatedAt = Date.parse(session.updatedAt);
    return updatedAt >= start && updatedAt <= now;
  });
  const names = usageAgentNames(window, agents);
  const costs = new Map<string, number>();
  let missingPrice = 0;
  let missingUsage = 0;
  for (const session of window) {
    if (!session.usage) {
      missingUsage += 1;
      continue;
    }
    if (session.usage.estimatedCost === undefined) {
      missingPrice += 1;
      continue;
    }
    costs.set(session.agentId, (costs.get(session.agentId) ?? 0) + session.usage.estimatedCost);
  }
  const date = new Date(now);
  const nextMonthDays = new Date(date.getFullYear(), date.getMonth() + 2, 0).getDate();
  const byAgent = [...costs]
    .map(([id, cost]) => ({
      id,
      name: names.get(id)!,
      estimatedCost: (cost / windowDays) * nextMonthDays,
    }))
    .sort(
      (a, b) =>
        b.estimatedCost - a.estimatedCost ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  return {
    windowDays,
    nextMonthDays,
    byAgent,
    missingPrice,
    missingUsage,
    ...(byAgent.length ? { total: byAgent.reduce((sum, row) => sum + row.estimatedCost, 0) } : {}),
  };
}
