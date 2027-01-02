import type { GuardrailSummary } from "../guardrails/guardrails.js";
import { MAX_SCHEDULE_NAME, MAX_SCHEDULE_PROMPT } from "../schedules/schedule.js";

export const MAX_WORKFLOW_NAME = MAX_SCHEDULE_NAME;
export const MAX_WORKFLOW_PROMPT = MAX_SCHEDULE_PROMPT;
export const MAX_WORKFLOW_STEPS = 20;
export const MAX_CONDITION_PATTERN = 500;
export interface WorkflowCondition {
  mode: "text" | "regex";
  pattern: string;
  ignoreCase: boolean;
  onMatch: string;
  onNoMatch?: string;
}
export interface WorkflowStep {
  id: string;
  agentId: string;
  projectId?: string;
  prompt: string;
  pauseForReview: boolean;
  parallel?: true;
  condition?: WorkflowCondition;
}
export interface WorkflowInput {
  name: string;
  steps: WorkflowStep[];
}
export interface SavedWorkflow extends WorkflowInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunStep {
  stepId: string;
  agentId: string;
  projectId?: string;
  prompt: string;
  pauseForReview?: true;
  parallel?: true;
  status: "pending" | "running" | "done" | "failed" | "cancelled" | "skipped" | "held";
  route?: "match" | "noMatch";
  condition?: WorkflowCondition;
  sessionId?: string;
  response?: string;
  guardrail?: GuardrailSummary;
  error?: string;
}
export interface WorkflowRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "paused" | "done" | "failed" | "stopped" | "held";
  steps: WorkflowRunStep[];
}
export type WorkflowRunFailure = {
  ok: false;
  reason: "notFound" | "alreadyRunning" | "limit" | "notRunning" | "notPaused";
};
export type WorkflowRunResult = { ok: true; runId: string } | WorkflowRunFailure;
export type WorkflowControlResult = { ok: true } | WorkflowRunFailure;
export interface WorkflowRunChanged {
  workflowId: string;
  run: WorkflowRun;
}
