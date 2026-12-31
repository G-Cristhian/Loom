import type { SavedAgent } from "../agents/agent.js";
import { isSessionBackend } from "../sessions/session.js";
import type { SavedTeam, TeamMember } from "./team.js";

/** Members whose saved agent can run a session (reviewed, with a session backend), in team order. Returns the team's own member objects, so callers can compare with includes(). */
export function runnableMembers(team: Pick<SavedTeam, "members">, agents: readonly SavedAgent[]): TeamMember[] {
  return team.members.filter((member) => agents.some((agent) => agent.id === member.agentSlug && !agent.imported && isSessionBackend(agent.backend.id)));
}

/** The agent a team task starts with: the saved lead if it can run, otherwise the first member that can. Never changes the team record. */
export function teamLead(team: Pick<SavedTeam, "leadAgentId">, runnable: readonly TeamMember[]): TeamMember | undefined {
  return runnable.find((member) => member.agentSlug === team.leadAgentId) ?? runnable[0];
}
