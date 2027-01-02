import type { StorageResult } from "../storage-result.js";
import type {
  SavedWorkflow,
  WorkflowControlResult,
  WorkflowInput,
  WorkflowRun,
  WorkflowRunChanged,
  WorkflowRunResult,
} from "./workflow.js";

export interface WorkflowBridge {
  run(id: string): Promise<StorageResult<WorkflowRunResult>>;
  continueRun(id: string, runId: string): Promise<StorageResult<WorkflowControlResult>>;
  stopRun(id: string, runId: string): Promise<StorageResult<WorkflowControlResult>>;
  listRuns(id: string): Promise<StorageResult<WorkflowRun[]>>;
  onRunChanged(callback: (change: WorkflowRunChanged) => void): () => void;
  list(): Promise<StorageResult<SavedWorkflow[]>>;
  create(input: WorkflowInput): Promise<StorageResult<SavedWorkflow>>;
  update(id: string, input: WorkflowInput): Promise<StorageResult<SavedWorkflow>>;
  delete(id: string): Promise<StorageResult<void>>;
}
