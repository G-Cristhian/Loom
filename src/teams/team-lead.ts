import type { SavedAgent } from "../agents/agent.js";
import { isSessionBackend } from "../sessions/session.js";
import type { SavedTeam, TeamMember } from "./team.js";

export function runnableMembers(
  team: Pick<SavedTeam, "members">,
  agents: readonly SavedAgent[],
): TeamMember[] {
  return team.members.filter((member) =>
    agents.some(
      (agent) =>
        agent.id === member.agentSlug && !agent.imported && isSessionBackend(agent.backend.id),
    ),
  );
}

export function teamLead(
  team: Pick<SavedTeam, "leadAgentId">,
  runnable: readonly TeamMember[],
): TeamMember | undefined {
  return runnable.find((member) => member.agentSlug === team.leadAgentId) ?? runnable[0];
}
