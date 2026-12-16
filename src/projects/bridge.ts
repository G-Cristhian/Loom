import type { StorageResult } from "../storage-result.js";
import type { ProjectInput, SavedProject } from "./project.js";

export interface ProjectBridge {
  list(): Promise<StorageResult<SavedProject[]>>;
  create(input: ProjectInput): Promise<StorageResult<SavedProject>>;
  update(id: string, input: ProjectInput): Promise<StorageResult<SavedProject>>;
  setAgents(id: string, agentIds: string[]): Promise<StorageResult<SavedProject>>;
  delete(id: string): Promise<StorageResult<void>>;
  addContextFiles(id: string): Promise<StorageResult<SavedProject>>;
  removeContextFile(id: string, path: string): Promise<StorageResult<SavedProject>>;
}
