import type { WorkflowInput, WorkflowStep } from "../src/workflows/workflow.js";

export const workflowDate = "2026-12-18T12:00:00.000Z";
export const workflowStep = (changes: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id: "step-one", agentId: "ada", prompt: "Review {{output}}", pauseForReview: false, ...changes,
});
export const workflowInput = (changes: Partial<WorkflowInput> = {}): WorkflowInput => ({
  name: "Review workflow", steps: [workflowStep()], ...changes,
});
