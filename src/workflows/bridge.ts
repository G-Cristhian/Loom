import type { StorageResult } from "../storage-result.js";
import type { SavedWorkflow, WorkflowInput } from "./workflow.js";

export interface WorkflowBridge {
  list(): Promise<StorageResult<SavedWorkflow[]>>;
  create(input: WorkflowInput): Promise<StorageResult<SavedWorkflow>>;
  update(id: string, input: WorkflowInput): Promise<StorageResult<SavedWorkflow>>;
  delete(id: string): Promise<StorageResult<void>>;
}
