import type { AgentTestCase } from "../agent-tests/agent-tests.js";
import type { AgentDraft } from "./agent.js";
import type { ScheduleInput } from "../schedules/schedule.js";
import type { WorkflowInput } from "../workflows/workflow.js";

export const MAX_TRANSFER_AGENTS = 100;
export const MAX_TRANSFER_SCHEDULES = 50;
export const MAX_TRANSFER_BYTES = 5 * 1024 * 1024;
// Generated conflict names use the same 100-character budget as schedules and workflows.
export const MAX_TRANSFER_NAME = 100;
export type TransferSchedule = Omit<ScheduleInput, "agentId" | "projectId" | "output"> & {
  output?: { file?: string; notify?: boolean };
};
export interface TransferAgent { ref: string; agent: AgentDraft; contextFiles: string[]; schedules: TransferSchedule[]; tests?: AgentTestCase[] }
export interface AgentTransfer {
  format: "loom-agents"; version: 1; exportedAt: string;
  agents: TransferAgent[]; workflows: WorkflowInput[];
}
export type ImportPlan = { ok: true; plan: AgentTransfer } | { ok: false; errors: string[] };
export type ImportChoice = "skip" | "rename" | "replace";
export type ImportChoices = Record<string, ImportChoice>;
export interface TransferCounts { agents: number; schedules: number; workflows: number }
export interface AgentExportResult extends TransferCounts { canceled: boolean; skippedWorkflows: number }
export interface AgentImportResult extends TransferCounts {
  savedAgentNames: string[]; skippedAgents: number; skippedWorkflows: string[]; errors: string[];
}
export type ImportPreview = (ImportPlan & { ok: false; conflicts: Record<string, string> })
  | (ImportPlan & { ok: true; conflicts: Record<string, string>; existingNames: string[] });
export type PickImportResult = { canceled: true } | { canceled: false; text: string; preview: ImportPreview };
