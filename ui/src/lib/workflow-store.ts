import type {
  SavedWorkflow,
  WorkflowControlResult,
  WorkflowInput,
  WorkflowRun,
  WorkflowRunChanged,
  WorkflowRunResult,
} from "../../../src/workflows/workflow.js";
import { request } from "./bridge-request";

export function listWorkflows(): Promise<SavedWorkflow[]> {
  return request(() => window.loom.workflows.list());
}
export function createWorkflow(input: WorkflowInput): Promise<SavedWorkflow> {
  return request(() => window.loom.workflows.create(input));
}
export function updateWorkflow(id: string, input: WorkflowInput): Promise<SavedWorkflow> {
  return request(() => window.loom.workflows.update(id, input));
}
export function deleteWorkflow(id: string): Promise<void> {
  return request(() => window.loom.workflows.delete(id));
}

export function runWorkflow(id: string): Promise<WorkflowRunResult> {
  return request(() => window.loom.workflows.run(id));
}
export function continueWorkflow(id: string, runId: string): Promise<WorkflowControlResult> {
  return request(() => window.loom.workflows.continueRun(id, runId));
}
export function stopWorkflow(id: string, runId: string): Promise<WorkflowControlResult> {
  return request(() => window.loom.workflows.stopRun(id, runId));
}
export function listWorkflowRuns(id: string): Promise<WorkflowRun[]> {
  return request(() => window.loom.workflows.listRuns(id));
}
export function onWorkflowRunChanged(callback: (change: WorkflowRunChanged) => void): () => void {
  return window.loom.workflows.onRunChanged(callback);
}
