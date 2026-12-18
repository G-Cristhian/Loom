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
