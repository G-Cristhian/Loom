import type { SavedAgent } from "../../../src/agents/agent";
import { isSessionBackend } from "../../../src/sessions/session";

export function sessionAgent(
  agents: readonly SavedAgent[],
  id: string | undefined,
): SavedAgent | undefined {
  return agents.find((agent) => agent.id === id && isSessionBackend(agent.backend.id));
}
