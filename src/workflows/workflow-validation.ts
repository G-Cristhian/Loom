import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, onlyKeys, slugId } from "../text-validation.js";
import { sessionText } from "../sessions/session.js";
import { S } from "../strings.js";
import { parallelGroups } from "./parallel-groups.js";
import {
  MAX_CONDITION_PATTERN,
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOW_PROMPT,
  MAX_WORKFLOW_STEPS,
  type SavedWorkflow,
  type WorkflowCondition,
  type WorkflowInput,
} from "./workflow.js";

export const workflowId = slugId;
export function workflowName(value: unknown): string {
  return fieldText(value, { kind: "text", required: true, maxLength: MAX_WORKFLOW_NAME });
}
export function workflowPrompt(value: unknown): string {
  return sessionText(value, MAX_WORKFLOW_PROMPT);
}
export function normalizeWorkflowCondition(
  input: unknown,
  index: number,
  stepIds: readonly string[],
): WorkflowCondition {
  const raw = object(input);
  onlyKeys(raw, ["mode", "pattern", "ignoreCase", "onMatch", "onNoMatch"]);
  const field = `steps.${index}.condition` as const;
  const errors = S.workflows.condition.errors;
  if (index === 0) throw new StorageError("invalid", field, errors.firstStep);
  if ((raw.mode !== "text" && raw.mode !== "regex") || typeof raw.ignoreCase !== "boolean")
    throw new StorageError("invalid", field);
  const pattern = typeof raw.pattern === "string" ? raw.pattern.trim() : "";
  if (
    typeof raw.pattern !== "string" ||
    /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/u.test(raw.pattern) ||
    !pattern ||
    pattern.length > MAX_CONDITION_PATTERN
  ) {
    throw new StorageError("invalid", `${field}.pattern`, errors.pattern(MAX_CONDITION_PATTERN));
  }
  if (raw.mode === "regex") {
    try {
      new RegExp(pattern, raw.ignoreCase ? "i" : "");
    } catch {
      throw new StorageError("invalid", `${field}.pattern`, errors.regex);
    }
  }
  function target(value: unknown, key: "onMatch" | "onNoMatch"): string {
    if (value === "end") return value;
    const to = typeof value === "string" ? stepIds.indexOf(value) : -1;
    if (to < 0) throw new StorageError("invalid", `${field}.${key}`, errors.target);
    if (to < index)
      throw new StorageError("invalid", `${field}.${key}`, errors.loop(index + 1, to + 1));
    return value as string;
  }
  return {
    mode: raw.mode,
    pattern,
    ignoreCase: raw.ignoreCase,
    onMatch: target(raw.onMatch, "onMatch"),
    ...(raw.onNoMatch === undefined ? {} : { onNoMatch: target(raw.onNoMatch, "onNoMatch") }),
  };
}
export function normalizeWorkflow(input: unknown): WorkflowInput {
  const raw = object(input);
  onlyKeys(raw, ["name", "steps"]);
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > MAX_WORKFLOW_STEPS)
    throw new StorageError("invalid");
  const seen = new Set<string>();
  const stepIds = Array.from(raw.steps, (input) => workflowId(object(input).id));
  const steps = Array.from(raw.steps, (input, index) => {
    const step = object(input);
    onlyKeys(step, [
      "id",
      "agentId",
      "projectId",
      "prompt",
      "pauseForReview",
      "condition",
      "parallel",
    ]);
    if (step.parallel !== undefined && step.parallel !== true)
      throw new StorageError(
        "invalid",
        `steps.${index}.parallel`,
        S.workflows.parallel.errors.flag,
      );
    const id = workflowId(step.id);
    if (seen.has(id) || typeof step.pauseForReview !== "boolean") throw new StorageError("invalid");
    seen.add(id);
    return {
      id,
      agentId: workflowId(step.agentId),
      ...(step.projectId === undefined ? {} : { projectId: workflowId(step.projectId) }),
      prompt: workflowPrompt(step.prompt),
      pauseForReview: step.pauseForReview,
      ...(step.parallel === true ? { parallel: true as const } : {}),
      ...(step.condition === undefined
        ? {}
        : { condition: normalizeWorkflowCondition(step.condition, index, stepIds) }),
    };
  });
  const [parallelError] = workflowParallelErrors(steps, stepIds);
  if (parallelError) throw parallelError;
  return { name: workflowName(raw.name), steps };
}

export function workflowParallelErrors(
  steps: readonly { parallel?: true; pauseForReview?: boolean; condition?: WorkflowCondition }[],
  stepIds: readonly string[],
): StorageError[] {
  const errors: StorageError[] = [];
  const text = S.workflows.parallel.errors;
  const groups = parallelGroups(steps);
  if (steps.at(-1)?.parallel)
    errors.push(new StorageError("invalid", `steps.${steps.length - 1}.parallel`, text.last));
  for (const { start, end } of groups) {
    if (end - start + 1 > 4)
      errors.push(new StorageError("invalid", `steps.${start}.parallel`, text.size));
    for (let index = start; index <= end; index++) {
      const step = steps[index];
      if (index > start && step.condition)
        errors.push(new StorageError("invalid", `steps.${index}.condition`, text.condition));
      if (index < end && step.pauseForReview)
        errors.push(new StorageError("invalid", `steps.${index}.pauseForReview`, text.pause));
      for (const key of ["onMatch", "onNoMatch"] as const) {
        const target = step.condition?.[key];
        if (target === undefined || target === "end") continue;
        const to = stepIds.indexOf(target);
        const group = groups.find(({ start, end }) => to > start && to <= end);
        if (group)
          errors.push(
            new StorageError(
              "invalid",
              `steps.${index}.condition.${key}`,
              text.target(to + 1, group.start + 1),
            ),
          );
      }
    }
  }
  return errors;
}
export function normalizeSavedWorkflow(input: unknown): Omit<SavedWorkflow, "id"> {
  const { id: _storedId, createdAt, updatedAt, ...editable } = object(input);
  return {
    ...normalizeWorkflow(editable),
    createdAt: normalizeCreatedAt(createdAt),
    updatedAt: normalizeCreatedAt(updatedAt),
  };
}
