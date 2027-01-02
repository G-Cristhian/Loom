import type { SavedAgent, AgentInput } from "../../../src/agents/agent.js";
import { request } from "./bridge-request";
import type { AgentMemory } from "../../../src/agents/agent-memory.js";

export const readMemory = (id: string): Promise<AgentMemory> =>
  request(() => window.loom.agents.readMemory(id));
export const saveMemory = (id: string, text: string): Promise<void> =>
  request(() => window.loom.agents.saveMemory(id, text));

export function listAgents(): Promise<SavedAgent[]> {
  return request(() => window.loom.agents.list());
}

export function saveAgent(agent: AgentInput, apiKey?: string): Promise<SavedAgent> {
  return request(() => window.loom.agents.save(agent, apiKey));
}

export function deleteAgent(id: string): Promise<void> {
  return request(() => window.loom.agents.delete(id));
}

export function addContextFiles(id: string): Promise<SavedAgent> {
  return request(() => window.loom.agents.addContextFiles(id));
}

export function removeContextFile(id: string, path: string): Promise<SavedAgent> {
  return request(() => window.loom.agents.removeContextFile(id, path));
}
