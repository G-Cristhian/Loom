import type {
  WorkflowCondition,
  WorkflowInput,
  WorkflowStep,
  WorkflowRun,
} from "../src/workflows/workflow.js";

export const workflowCondition = (changes: Partial<WorkflowCondition> = {}): WorkflowCondition => ({
  mode: "text",
  pattern: "approved",
  ignoreCase: true,
  onMatch: "end",
  ...changes,
});

export const workflowDate = "2026-12-18T12:00:00.000Z";
export const workflowStep = (changes: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id: "step-one",
  agentId: "ada",
  prompt: "Review {{output}}",
  pauseForReview: false,
  ...changes,
});
export const workflowInput = (changes: Partial<WorkflowInput> = {}): WorkflowInput => ({
  name: "Review workflow",
  steps: [workflowStep()],
  ...changes,
});

export const workflowRun = (changes: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: "run-one",
  startedAt: workflowDate,
  status: "running",
  steps: ["one", "two", "three"].map((stepId) => ({
    stepId,
    agentId: "ada",
    prompt: "Review {{output}}",
    status: "pending",
  })),
  ...changes,
});

export const pausedWorkflowRun = (): WorkflowRun => {
  const run = workflowRun({ status: "paused" });
  run.steps[0] = {
    ...run.steps[0],
    pauseForReview: true,
    status: "done",
    sessionId: "session-one",
    response: "  Full\nreply  ",
  };
  return run;
};
