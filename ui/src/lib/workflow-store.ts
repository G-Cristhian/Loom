import type { SavedWorkflow, WorkflowInput } from "../../../src/workflows/workflow.js";
import { request } from "./bridge-request";

export function listWorkflows(): Promise<SavedWorkflow[]> { return request(() => window.loom.workflows.list()); }
export function createWorkflow(input: WorkflowInput): Promise<SavedWorkflow> { return request(() => window.loom.workflows.create(input)); }
export function updateWorkflow(id: string, input: WorkflowInput): Promise<SavedWorkflow> { return request(() => window.loom.workflows.update(id, input)); }
export function deleteWorkflow(id: string): Promise<void> { return request(() => window.loom.workflows.delete(id)); }
