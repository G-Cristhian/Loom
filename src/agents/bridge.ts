import type { SavedAgent, AgentInput } from "./agent.js";
import type { StorageResult } from "../storage-result.js";
import type { AgentMemory } from "./agent-memory.js";

export interface AgentBridge {
  list(): Promise<StorageResult<SavedAgent[]>>;
  save(agent: AgentInput, apiKey?: string): Promise<StorageResult<SavedAgent>>;
  delete(id: string): Promise<StorageResult<void>>;
  readMemory(id: string): Promise<StorageResult<AgentMemory>>;
  saveMemory(id: string, text: string): Promise<StorageResult<void>>;
  addContextFiles(id: string): Promise<StorageResult<SavedAgent>>;
  removeContextFile(id: string, path: string): Promise<StorageResult<SavedAgent>>;
}
