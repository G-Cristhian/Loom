import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { sessionText } from "../sessions/session.js";
import { MAX_WORKFLOW_NAME, MAX_WORKFLOW_PROMPT, MAX_WORKFLOW_STEPS, type SavedWorkflow, type WorkflowInput } from "./workflow.js";

function onlyKeys(raw: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(raw).some((key) => !keys.includes(key))) throw new StorageError("invalid");
}
export function workflowId(value: unknown): string {
  if (!validSlugId(value)) throw new StorageError("invalid");
  return value;
}
export function workflowName(value: unknown): string {
  return fieldText(value, { kind: "text", required: true, maxLength: MAX_WORKFLOW_NAME });
}
export function workflowPrompt(value: unknown): string {
  return sessionText(value, MAX_WORKFLOW_PROMPT);
}
export function normalizeWorkflow(input: unknown): WorkflowInput {
  const raw = object(input);
  onlyKeys(raw, ["name", "steps"]);
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > MAX_WORKFLOW_STEPS) throw new StorageError("invalid");
  const seen = new Set<string>();
  const steps = Array.from(raw.steps, (input) => {
    const step = object(input);
    onlyKeys(step, ["id", "agentId", "projectId", "prompt", "pauseForReview"]);
    const id = workflowId(step.id);
    if (seen.has(id) || typeof step.pauseForReview !== "boolean") throw new StorageError("invalid");
    seen.add(id);
    return {
      id, agentId: workflowId(step.agentId),
      ...(step.projectId === undefined ? {} : { projectId: workflowId(step.projectId) }),
      prompt: workflowPrompt(step.prompt), pauseForReview: step.pauseForReview,
    };
  });
  return { name: workflowName(raw.name), steps };
}
export function normalizeSavedWorkflow(input: unknown): SavedWorkflow {
  const { id, createdAt, updatedAt, ...editable } = object(input);
  return { ...normalizeWorkflow(editable), id: workflowId(id),
    createdAt: normalizeCreatedAt(createdAt), updatedAt: normalizeCreatedAt(updatedAt) };
}
