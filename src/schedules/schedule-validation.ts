import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { MAX_REPLY_TEXT, sessionId, sessionText } from "../sessions/session.js";
import { normalizeCron, validCron } from "./cron.js";
import { MAX_SCHEDULE_NAME, MAX_SCHEDULE_PROMPT, type Schedule, type ScheduleInput, type ScheduleRun, type ScheduleTrigger } from "./schedule.js";

const inputKeys = ["name", "agentId", "projectId", "prompt", "enabled", "trigger"];
function onlyKeys(raw: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(raw).some((key) => !keys.includes(key))) throw new StorageError("invalid");
}
export function scheduleId(value: unknown): string {
  if (!validSlugId(value)) throw new StorageError("invalid");
  return value;
}
export function scheduleEnabled(value: unknown): boolean {
  if (typeof value !== "boolean") throw new StorageError("invalid");
  return value;
}
export function normalizeTrigger(input: unknown): ScheduleTrigger {
  const raw = object(input);
  if (raw.kind === "interval") {
    onlyKeys(raw, ["kind", "every", "unit"]);
    if (typeof raw.every !== "number" || !Number.isInteger(raw.every) || raw.every < 1 || raw.every > 999
      || (raw.unit !== "minutes" && raw.unit !== "hours" && raw.unit !== "days")) throw new StorageError("invalid");
    return { kind: "interval", every: raw.every, unit: raw.unit };
  }
  onlyKeys(raw, ["kind", "expression"]);
  if (raw.kind !== "cron" || !validCron(raw.expression)) throw new StorageError("invalid");
  return { kind: "cron", expression: normalizeCron(raw.expression) };
}
export function normalizeSchedule(input: unknown): ScheduleInput {
  const raw = object(input);
  onlyKeys(raw, inputKeys);
  return {
    name: fieldText(raw.name, { kind: "text", required: true, maxLength: MAX_SCHEDULE_NAME }),
    agentId: scheduleId(raw.agentId), ...(raw.projectId === undefined ? {} : { projectId: scheduleId(raw.projectId) }),
    prompt: sessionText(raw.prompt, MAX_SCHEDULE_PROMPT), enabled: scheduleEnabled(raw.enabled), trigger: normalizeTrigger(raw.trigger),
  };
}
export function normalizeSavedSchedule(input: unknown): Schedule {
  const raw = object(input);
  const { createdAt, updatedAt, ...editable } = raw;
  return { ...normalizeSchedule(editable), createdAt: normalizeCreatedAt(createdAt), updatedAt: normalizeCreatedAt(updatedAt) };
}
export function normalizeScheduleRun(input: unknown): ScheduleRun {
  const raw = object(input);
  onlyKeys(raw, ["id", "startedAt", "finishedAt", "status", "prompt", "response", "error", "reason", "sessionId", "trigger"]);
  if (raw.trigger !== undefined && raw.trigger !== "manual") throw new StorageError("invalid");
  if (raw.status !== "ran" && raw.status !== "skipped" && raw.status !== "failed") throw new StorageError("invalid");
  const requiredKey = { ran: "response", failed: "error", skipped: "reason" }[raw.status];
  const optionalText = (key: "response" | "error" | "reason") => {
    if (raw[key] === undefined && key !== requiredKey) return {};
    if (key === "response") {
      // Keep the runner's full reply, including formatting, with the same text cap.
      if (typeof raw.response !== "string" || raw.response.length > MAX_REPLY_TEXT || (key === requiredKey && !raw.response.trim())) throw new StorageError("invalid");
      return { response: raw.response };
    }
    return { [key]: fieldText(raw[key], { kind: "multiline", required: key === requiredKey, maxLength: MAX_SCHEDULE_PROMPT }) };
  };
  return {
    id: scheduleId(raw.id), startedAt: normalizeCreatedAt(raw.startedAt),
    ...(raw.finishedAt === undefined ? {} : { finishedAt: normalizeCreatedAt(raw.finishedAt) }),
    ...(raw.sessionId === undefined ? {} : { sessionId: sessionId(raw.sessionId) }),
    ...(raw.trigger === "manual" ? { trigger: raw.trigger } : {}),
    status: raw.status, prompt: sessionText(raw.prompt, MAX_SCHEDULE_PROMPT),
    ...optionalText("response"), ...optionalText("error"), ...optionalText("reason"),
  };
}
