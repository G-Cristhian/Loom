import type { SavedAgent, AgentInput } from "./agent.js";
import type { StorageResult } from "../storage-result.js";

export interface AgentBridge {
  list(): Promise<StorageResult<SavedAgent[]>>;
  save(agent: AgentInput, apiKey?: string): Promise<StorageResult<SavedAgent>>;
  delete(id: string): Promise<StorageResult<void>>;
  addContextFiles(id: string): Promise<StorageResult<SavedAgent>>;
  removeContextFile(id: string, path: string): Promise<StorageResult<SavedAgent>>;
}
