import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import type { SessionSummary } from "../../../src/sessions/session";
import { S } from "../../../src/strings";

export type UsagePeriod = keyof typeof S.usage.periods;
export interface UsageTotals {
  sessions: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCost?: number;
}
export interface UsageRow extends UsageTotals { id: string; name: string }
export interface UsageSummary {
  totals: UsageTotals;
  byAgent: UsageRow[];
  byProject: UsageRow[];
  missingUsage: number;
  missingPrice: number;
}

function emptyTotals(): UsageTotals { return { sessions: 0, tokensIn: 0, tokensOut: 0 }; }

function addSession(totals: UsageTotals, { usage }: SessionSummary) {
  totals.sessions += 1;
  if (!usage) return;
  totals.tokensIn += usage.tokensIn;
  totals.tokensOut += usage.tokensOut;
  if (usage.estimatedCost !== undefined) totals.estimatedCost = (totals.estimatedCost ?? 0) + usage.estimatedCost;
}

function roundCost(totals: UsageTotals) {
  if (totals.estimatedCost !== undefined) totals.estimatedCost = Number(totals.estimatedCost.toFixed(6));
}

function sortedRows(rows: Map<string, UsageRow>): UsageRow[] {
  const values = [...rows.values()];
  values.forEach(roundCost);
  return values.sort((a, b) => Number(b.estimatedCost !== undefined) - Number(a.estimatedCost !== undefined)
    || (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0)
    || (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut)
    || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Usage is a session total attributed to updatedAt, never apportioned across days. */
export function summarizeUsage(sessions: readonly SessionSummary[], period: UsagePeriod, now: number,
  agents: readonly { id: SavedAgent["id"]; identity: Pick<SavedAgent["identity"], "name"> }[],
  projects: readonly Pick<SavedProject, "id" | "name">[]): UsageSummary {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const start = period === "today" ? midnight.getTime() : now - (period === "week" ? 7 : 30) * 86_400_000;
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.identity.name]));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  const byAgent = new Map<string, UsageRow>();
  const byProject = new Map<string, UsageRow>();
  const latestAgentSession = new Map<string, { updatedAt: number; id: string }>();
  const totals = emptyTotals();
  let missingUsage = 0;
  let missingPrice = 0;
  for (const session of sessions) {
    const updatedAt = Date.parse(session.updatedAt);
    if (period !== "all" && !(updatedAt >= start)) continue;
    addSession(totals, session);
    if (!session.usage) missingUsage += 1;
    else if (session.usage.estimatedCost === undefined) missingPrice += 1;
    const agent = byAgent.get(session.agentId) ?? { ...emptyTotals(), id: session.agentId,
      name: agentNames.get(session.agentId) ?? S.usage.deletedAgent(session.agentName) };
    if (!agentNames.has(session.agentId)) {
      const latest = latestAgentSession.get(session.agentId);
      if (!latest || updatedAt > latest.updatedAt || (updatedAt === latest.updatedAt && session.id.localeCompare(latest.id) < 0)) {
        agent.name = S.usage.deletedAgent(session.agentName);
        latestAgentSession.set(session.agentId, { updatedAt, id: session.id });
      }
    }
    addSession(agent, session);
    byAgent.set(agent.id, agent);
    // Saved IDs are nonempty slugs, so neither reserved key can collide with a project.
    const projectId = !session.projectId ? "" : projectNames.has(session.projectId) ? session.projectId : ":deleted";
    const project = byProject.get(projectId) ?? { ...emptyTotals(), id: projectId,
      name: projectNames.get(projectId) ?? (session.projectId ? S.usage.deletedProject : S.usage.noProject) };
    addSession(project, session);
    byProject.set(project.id, project);
  }
  roundCost(totals);
  return { totals, byAgent: sortedRows(byAgent), byProject: sortedRows(byProject), missingUsage, missingPrice };
}
