import { MAX_SCHEDULE_NAME, MAX_SCHEDULE_PROMPT } from "../schedules/schedule.js";

export const MAX_WORKFLOW_NAME = MAX_SCHEDULE_NAME;
export const MAX_WORKFLOW_PROMPT = MAX_SCHEDULE_PROMPT;
export const MAX_WORKFLOW_STEPS = 20;
export interface WorkflowStep {
  id: string;
  agentId: string;
  projectId?: string;
  prompt: string;
  pauseForReview: boolean;
}
export interface WorkflowInput { name: string; steps: WorkflowStep[] }
export interface SavedWorkflow extends WorkflowInput { id: string; createdAt: string; updatedAt: string }

export interface WorkflowRunStep {
  stepId: string;
  agentId: string;
  projectId?: string;
  prompt: string;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  sessionId?: string;
  response?: string;
  error?: string;
}
export interface WorkflowRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "done" | "failed";
  steps: WorkflowRunStep[];
}
export type WorkflowRunResult = { ok: true; runId: string }
  | { ok: false; reason: "notFound" | "alreadyRunning" | "limit" | "notRunning" };
export interface WorkflowRunChanged { workflowId: string; run: WorkflowRun }
