import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import type { SessionSummary } from "../../../src/sessions/session";
import { S } from "../../../src/strings";

export type UsagePeriod = keyof typeof S.usage.periods;
export type UsageAgent = { id: SavedAgent["id"]; identity: Pick<SavedAgent["identity"], "name"> };
export const USAGE_DAY_MS = 86_400_000;

export function usagePeriodStart(period: UsagePeriod, now: number): number {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return period === "all"
    ? -Infinity
    : period === "today"
      ? midnight.getTime()
      : now - (period === "week" ? 7 : 30) * USAGE_DAY_MS;
}

export function usageAgentNames(
  sessions: readonly SessionSummary[],
  agents: readonly UsageAgent[],
): Map<string, string> {
  const names = new Map(agents.map((agent) => [agent.id, agent.identity.name]));
  const currentIds = new Set(names.keys());
  const latest = new Map<string, SessionSummary>();
  for (const session of sessions) {
    if (currentIds.has(session.agentId)) continue;
    const previous = latest.get(session.agentId);
    const time = Date.parse(session.updatedAt);
    const previousTime = previous ? Date.parse(previous.updatedAt) : -Infinity;
    if (
      !previous ||
      time > previousTime ||
      (time === previousTime && session.id.localeCompare(previous.id) < 0)
    ) {
      latest.set(session.agentId, session);
      names.set(session.agentId, S.usage.deletedAgent(session.agentName));
    }
  }
  return names;
}
interface UsageTotals {
  sessions: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCost?: number;
}
export interface UsageRow extends UsageTotals {
  id: string;
  name: string;
}
interface UsageSummary {
  totals: UsageTotals;
  byAgent: UsageRow[];
  byProject: UsageRow[];
  missingUsage: number;
  missingPrice: number;
}

function emptyTotals(): UsageTotals {
  return { sessions: 0, tokensIn: 0, tokensOut: 0 };
}

function addSession(totals: UsageTotals, { usage }: SessionSummary) {
  totals.sessions += 1;
  if (!usage) return;
  totals.tokensIn += usage.tokensIn;
  totals.tokensOut += usage.tokensOut;
  if (usage.estimatedCost !== undefined)
    totals.estimatedCost = (totals.estimatedCost ?? 0) + usage.estimatedCost;
}

function roundCost(totals: UsageTotals) {
  if (totals.estimatedCost !== undefined)
    totals.estimatedCost = Number(totals.estimatedCost.toFixed(6));
}

function sortedRows(rows: Map<string, UsageRow>): UsageRow[] {
  const values = [...rows.values()];
  values.forEach(roundCost);
  return values.sort(
    (a, b) =>
      Number(b.estimatedCost !== undefined) - Number(a.estimatedCost !== undefined) ||
      (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0) ||
      b.tokensIn + b.tokensOut - (a.tokensIn + a.tokensOut) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

export function summarizeUsage(
  sessions: readonly SessionSummary[],
  period: UsagePeriod,
  now: number,
  agents: readonly UsageAgent[],
  projects: readonly Pick<SavedProject, "id" | "name">[],
): UsageSummary {
  const start = usagePeriodStart(period, now);
  const inPeriod = sessions.filter(
    (session) => period === "all" || Date.parse(session.updatedAt) >= start,
  );
  const agentNames = usageAgentNames(inPeriod, agents);
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const byAgent = new Map<string, UsageRow>();
  const byProject = new Map<string, UsageRow>();
  const totals = emptyTotals();
  let missingUsage = 0;
  let missingPrice = 0;
  for (const session of inPeriod) {
    addSession(totals, session);
    if (!session.usage) missingUsage += 1;
    else if (session.usage.estimatedCost === undefined) missingPrice += 1;
    const agent = byAgent.get(session.agentId) ?? {
      ...emptyTotals(),
      id: session.agentId,
      name: agentNames.get(session.agentId)!,
    };
    addSession(agent, session);
    byAgent.set(agent.id, agent);
    const projectId = !session.projectId
      ? ""
      : projectNames.has(session.projectId)
        ? session.projectId
        : ":deleted";
    const project = byProject.get(projectId) ?? {
      ...emptyTotals(),
      id: projectId,
      name:
        projectNames.get(projectId) ??
        (session.projectId ? S.usage.deletedProject : S.usage.noProject),
    };
    addSession(project, session);
    byProject.set(project.id, project);
  }
  roundCost(totals);
  return {
    totals,
    byAgent: sortedRows(byAgent),
    byProject: sortedRows(byProject),
    missingUsage,
    missingPrice,
  };
}
