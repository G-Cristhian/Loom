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
  pauseForReview?: true;
  status: "pending" | "running" | "done" | "failed" | "cancelled";
  sessionId?: string;
  response?: string;
  error?: string;
}
export interface WorkflowRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "paused" | "done" | "failed" | "stopped";
  steps: WorkflowRunStep[];
}
export type WorkflowRunFailure = { ok: false; reason: "notFound" | "alreadyRunning" | "limit" | "notRunning" | "notPaused" };
export type WorkflowRunResult = { ok: true; runId: string } | WorkflowRunFailure;
export type WorkflowControlResult = { ok: true } | WorkflowRunFailure;
export interface WorkflowRunChanged { workflowId: string; run: WorkflowRun }
