import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, onlyKeys, slugId } from "../text-validation.js";
import { MAX_REPLY_TEXT, sessionId, sessionText } from "../sessions/session.js";
import { normalizeCron, validCron } from "./cron.js";
import { MAX_OUTPUT_ERROR, MAX_SCHEDULE_NAME, MAX_SCHEDULE_PROMPT, type Schedule, type ScheduleSaveInput, type ScheduleRun, type ScheduleTrigger, type ScheduleOutput, type ScheduleOutputInput } from "./schedule.js";
import { relativePath } from "../relative-path.js";
import { watchFolder, watchPattern, validWatchPath } from "./watch-pattern.js";
import { webhookSecret, webhookUrl } from "./webhook.js";

const inputKeys = ["name", "agentId", "projectId", "prompt", "enabled", "trigger", "output"];
export const scheduleId = slugId;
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
  if (raw.kind === "watch") {
    onlyKeys(raw, ["kind", "folder", "pattern"]);
    const folder = watchFolder(raw.folder);
    const pattern = watchPattern(raw.pattern);
    return { kind: "watch", folder, ...(pattern ? { pattern } : {}) };
  }
  onlyKeys(raw, ["kind", "expression"]);
  if (raw.kind !== "cron" || !validCron(raw.expression)) throw new StorageError("invalid");
  return { kind: "cron", expression: normalizeCron(raw.expression) };
}
export function outputFilePath(value: unknown): string {
  try {
    const path = relativePath(typeof value === "string" ? value.trim() : value);
    if (path.length > 260 || /[\x01-\x1f\x7f-\x9f]/.test(path) || path.split("/").some((part) => part.toLowerCase() === ".git")) throw new StorageError("invalid");
    return path;
  } catch { throw new StorageError("invalid", "output.file"); }
}
function parseWebhook(input: unknown, saved: boolean): ScheduleOutputInput["webhook"] {
  if (input === undefined) return undefined;
  const hook = object(input);
  onlyKeys(hook, ["url", "secret"]);
  const url = webhookUrl(hook.url);
  if (saved && hook.secret !== undefined && hook.secret !== "keychain") throw new StorageError("invalid");
  const secret = hook.secret === undefined || hook.secret === null ? hook.secret : webhookSecret(hook.secret);
  return url ? { url, ...(secret === undefined ? {} : { secret }) } : undefined;
}
export function normalizeOutput(input: unknown, saved: true): ScheduleOutput | undefined;
export function normalizeOutput(input: unknown, saved?: false): ScheduleOutputInput | undefined;
export function normalizeOutput(input: unknown, saved = false): ScheduleOutputInput | undefined {
  if (input === undefined) return undefined;
  const raw = object(input);
  onlyKeys(raw, ["file", "notify", "webhook"]);
  if (raw.notify !== undefined && typeof raw.notify !== "boolean") throw new StorageError("invalid");
  const value = typeof raw.file === "string" ? raw.file.trim() : raw.file;
  const file = value === undefined || value === "" ? undefined : outputFilePath(value);
  let webhook: ScheduleOutputInput["webhook"];
  try { webhook = parseWebhook(raw.webhook, saved); }
  catch (error) {
    if (!saved) throw error;
    // An invalid saved webhook must not hide the schedule.
  }
  return file || raw.notify || webhook ? { ...(file ? { file } : {}), ...(raw.notify ? { notify: true } : {}), ...(webhook ? { webhook } : {}) } : undefined;
}
function scheduleFields(raw: Record<string, unknown>): Omit<ScheduleSaveInput, "output"> {
  return {
    name: fieldText(raw.name, { kind: "text", required: true, maxLength: MAX_SCHEDULE_NAME }),
    agentId: scheduleId(raw.agentId), ...(raw.projectId === undefined ? {} : { projectId: scheduleId(raw.projectId) }),
    prompt: sessionText(raw.prompt, MAX_SCHEDULE_PROMPT), enabled: scheduleEnabled(raw.enabled), trigger: normalizeTrigger(raw.trigger),
  };
}
export function normalizeSchedule(input: unknown): ScheduleSaveInput {
  const raw = object(input);
  onlyKeys(raw, inputKeys);
  const output = normalizeOutput(raw.output);
  return { ...scheduleFields(raw), ...(output ? { output } : {}) };
}
export function normalizeSavedSchedule(input: unknown): Schedule {
  const raw = object(input);
  onlyKeys(raw, [...inputKeys, "createdAt", "updatedAt"]);
  const output = normalizeOutput(raw.output, true);
  return { ...scheduleFields(raw), ...(output ? { output } : {}),
    createdAt: normalizeCreatedAt(raw.createdAt), updatedAt: normalizeCreatedAt(raw.updatedAt) };
}
export function normalizeScheduleRun(input: unknown): ScheduleRun {
  const raw = object(input);
  onlyKeys(raw, ["id", "startedAt", "finishedAt", "status", "prompt", "response", "error", "reason", "sessionId", "trigger", "outputError", "webhookError", "file", "guardrail"]);
  if (raw.file !== undefined && !validWatchPath(raw.file)) throw new StorageError("invalid");
  if (raw.trigger !== undefined && raw.trigger !== "manual") throw new StorageError("invalid");
  if (raw.status !== "ran" && raw.status !== "skipped" && raw.status !== "failed" && raw.status !== "held") throw new StorageError("invalid");
  const requiredKey = { ran: "response", held: "response", failed: "error", skipped: "reason" }[raw.status];
  const optionalText = (key: "response" | "error" | "reason") => {
    if (raw[key] === undefined && key !== requiredKey) return {};
    if (key === "response") {
      // Keep the runner's full reply, including formatting, with the same text cap.
      if (typeof raw.response !== "string" || raw.response.length > MAX_REPLY_TEXT || (key === requiredKey && !raw.response.trim())) throw new StorageError("invalid");
      return { response: raw.response };
    }
    return { [key]: fieldText(raw[key], { kind: "multiline", required: key === requiredKey, maxLength: MAX_SCHEDULE_PROMPT }) };
  };
  let guardrail: ScheduleRun["guardrail"];
  if (raw.guardrail !== undefined) {
    const check = object(raw.guardrail);
    if (!Array.isArray(check.rules) || !check.rules.length || check.rules.length > 200
      || !check.rules.every((name) => typeof name === "string" && name.length <= 200)
      || typeof check.held !== "boolean" || (check.incomplete !== undefined && check.incomplete !== true)) throw new StorageError("invalid");
    guardrail = { rules: check.rules as string[], held: check.held, ...(check.incomplete ? { incomplete: true } : {}) };
  }
  return {
    ...(guardrail ? { guardrail } : {}),
    id: scheduleId(raw.id), startedAt: normalizeCreatedAt(raw.startedAt),
    ...(raw.finishedAt === undefined ? {} : { finishedAt: normalizeCreatedAt(raw.finishedAt) }),
    ...(raw.sessionId === undefined ? {} : { sessionId: sessionId(raw.sessionId) }),
    ...(raw.file === undefined ? {} : { file: raw.file as string }),
    ...(raw.trigger === "manual" ? { trigger: raw.trigger } : {}),
    ...(raw.outputError === undefined ? {} : { outputError: fieldText(raw.outputError, { kind: "text", required: true, maxLength: MAX_OUTPUT_ERROR }) }),
    ...(raw.webhookError === undefined ? {} : { webhookError: fieldText(raw.webhookError, { kind: "text", required: true, maxLength: MAX_OUTPUT_ERROR }) }),
    status: raw.status, prompt: sessionText(raw.prompt, MAX_SCHEDULE_PROMPT),
    ...optionalText("response"), ...optionalText("error"), ...optionalText("reason"),
  };
}
