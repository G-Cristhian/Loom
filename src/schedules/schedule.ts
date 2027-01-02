import type { GuardrailSummary } from "../guardrails/guardrails.js";
import { MAX_TEMPLATE_NAME, MAX_TEMPLATE_TEXT } from "../templates/template.js";

export const MAX_SCHEDULE_NAME = MAX_TEMPLATE_NAME;
export const MAX_SCHEDULE_PROMPT = MAX_TEMPLATE_TEXT;
export type ScheduleTrigger =
  | { kind: "interval"; every: number; unit: "minutes" | "hours" | "days" }
  | { kind: "cron"; expression: string }
  | { kind: "watch"; folder: string; pattern?: string };
export interface ScheduleOutput {
  file?: string;
  notify?: boolean;
  webhook?: { url: string; secret?: "keychain" };
}
export interface ScheduleOutputInput extends Omit<ScheduleOutput, "webhook"> {
  webhook?: { url: string; secret?: string | null };
}
export const MAX_OUTPUT_ERROR = 512;
export interface ScheduleInput {
  output?: ScheduleOutput;
  name: string;
  agentId: string;
  projectId?: string;
  prompt: string;
  enabled: boolean;
  trigger: ScheduleTrigger;
}
export interface Schedule extends ScheduleInput {
  createdAt: string;
  updatedAt: string;
}
export interface SavedSchedule extends Schedule {
  id: string;
}
export interface ScheduleSaveInput extends Omit<ScheduleInput, "output"> {
  output?: ScheduleOutputInput;
}
export interface ScheduleView extends Omit<SavedSchedule, "output"> {
  output?: Omit<ScheduleOutput, "webhook"> & { webhook?: { url: string; hasSecret: boolean } };
}
export function scheduleView({ output, ...schedule }: SavedSchedule): ScheduleView {
  if (!output) return schedule;
  const { webhook, ...other } = output;
  return {
    ...schedule,
    output: {
      ...other,
      ...(webhook
        ? { webhook: { url: webhook.url, hasSecret: webhook.secret === "keychain" } }
        : {}),
    },
  };
}
export type RunNowResult =
  { ok: true } | { ok: false; reason: "notFound" | "alreadyRunning" | "notRunning" | "watch" };
export type SkipNextResult =
  | { ok: true; slot: string }
  | {
      ok: false;
      reason:
        | "notFound"
        | "disabled"
        | "noUpcomingSlot"
        | "alreadySkipped"
        | "slotChanged"
        | "notRunning";
    };
export interface ScheduleStatus {
  running: boolean;
  nextRun?: string;
  skippedRun?: string;
  watchError?: string;
}
export interface ScheduleRun {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "ran" | "skipped" | "failed" | "held";
  prompt: string;
  sessionId?: string;
  response?: string;
  error?: string;
  reason?: string;
  guardrail?: GuardrailSummary;
  file?: string;
  trigger?: "manual";
  outputError?: string;
  webhookError?: string;
}
