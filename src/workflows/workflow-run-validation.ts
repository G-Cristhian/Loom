import { normalizeGuardrailSummary } from "../guardrails/guardrails.js";
import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, onlyKeys, slugId } from "../text-validation.js";
import { MAX_MESSAGE_TEXT, MAX_REPLY_TEXT, sessionId } from "../sessions/session.js";
import { MAX_WORKFLOW_STEPS, type WorkflowRun, type WorkflowRunStep } from "./workflow.js";
import { normalizeWorkflowCondition, workflowParallelErrors } from "./workflow-validation.js";
import { parallelGroups } from "./parallel-groups.js";

export function normalizeWorkflowRun(input: unknown): WorkflowRun {
  const raw = object(input);
  onlyKeys(raw, ["id", "startedAt", "finishedAt", "status", "steps"]);
  if (
    raw.status !== "running" &&
    raw.status !== "paused" &&
    raw.status !== "done" &&
    raw.status !== "failed" &&
    raw.status !== "stopped" &&
    raw.status !== "held"
  )
    throw new StorageError("invalid");
  if (!Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > MAX_WORKFLOW_STEPS)
    throw new StorageError("invalid");
  const stepIds = Array.from(raw.steps, (input) => slugId(object(input).stepId));
  const steps = raw.steps.map((input, index): WorkflowRunStep => {
    const step = object(input);
    onlyKeys(step, [
      "stepId",
      "agentId",
      "projectId",
      "prompt",
      "pauseForReview",
      "parallel",
      "status",
      "sessionId",
      "response",
      "error",
      "condition",
      "route",
      "guardrail",
    ]);
    if (Object.hasOwn(step, "pauseForReview") && step.pauseForReview !== true)
      throw new StorageError("invalid");
    if (Object.hasOwn(step, "parallel") && step.parallel !== true)
      throw new StorageError("invalid");
    if (
      step.status !== "pending" &&
      step.status !== "running" &&
      step.status !== "done" &&
      step.status !== "failed" &&
      step.status !== "cancelled" &&
      step.status !== "skipped" &&
      step.status !== "held"
    )
      throw new StorageError("invalid");
    if (
      index === 0 &&
      (step.condition !== undefined || step.route !== undefined || step.status === "skipped")
    )
      throw new StorageError("invalid");
    if (
      step.route !== undefined &&
      ((step.route !== "match" && step.route !== "noMatch") ||
        step.condition === undefined ||
        step.status === "pending")
    )
      throw new StorageError("invalid");
    if (
      typeof step.prompt !== "string" ||
      step.prompt.length > MAX_MESSAGE_TEXT ||
      (step.status !== "failed" && !step.prompt.trim())
    )
      throw new StorageError("invalid");
    if (
      step.response !== undefined &&
      (typeof step.response !== "string" || step.response.length > MAX_REPLY_TEXT)
    )
      throw new StorageError("invalid");
    if (step.status === "done" && (step.response === undefined || step.sessionId === undefined))
      throw new StorageError("invalid");
    if (step.status === "failed" && step.error === undefined) throw new StorageError("invalid");
    if (
      (step.status === "pending" || step.status === "skipped") &&
      (step.sessionId !== undefined || step.response !== undefined || step.error !== undefined)
    )
      throw new StorageError("invalid");
    if (step.status === "cancelled" && step.sessionId !== undefined && step.error === undefined)
      throw new StorageError("invalid");
    if (step.status !== "done" && step.response !== undefined) throw new StorageError("invalid");
    if (step.status !== "failed" && step.status !== "cancelled" && step.error !== undefined)
      throw new StorageError("invalid");
    const guardrail =
      step.guardrail === undefined ? undefined : normalizeGuardrailSummary(step.guardrail);
    return {
      ...(guardrail ? { guardrail } : {}),
      stepId: slugId(step.stepId),
      agentId: slugId(step.agentId),
      prompt: step.prompt,
      status: step.status,
      ...(step.pauseForReview === true ? { pauseForReview: true } : {}),
      ...(step.parallel === true ? { parallel: true } : {}),
      ...(step.condition === undefined
        ? {}
        : { condition: normalizeWorkflowCondition(step.condition, index, stepIds) }),
      ...(step.route === undefined ? {} : { route: step.route as "match" | "noMatch" }),
      ...(step.projectId === undefined ? {} : { projectId: slugId(step.projectId) }),
      ...(step.sessionId === undefined ? {} : { sessionId: sessionId(step.sessionId) }),
      ...(step.response === undefined ? {} : { response: step.response as string }),
      ...(step.error === undefined
        ? {}
        : {
            error: fieldText(step.error, {
              kind: "multiline",
              required: true,
              maxLength: MAX_MESSAGE_TEXT,
            }),
          }),
    };
  });
  if (new Set(steps.map((step) => step.stepId)).size !== steps.length)
    throw new StorageError("invalid");
  if (workflowParallelErrors(steps, stepIds).length) throw new StorageError("invalid");
  const groups = parallelGroups(steps).map(({ start, end }) => steps.slice(start, end + 1));
  const first = groups.findIndex(
    (group) =>
      !group.every((step) => step.status === "done") &&
      !group.every((step) => step.status === "skipped"),
  );
  const current = groups[first];
  const remaining = groups.slice(first + 1).flat();
  const completed = groups.slice(0, first).flat();
  const validOrder =
    raw.status === "done"
      ? first === -1
      : raw.status === "failed"
        ? current?.some((step) => step.status === "failed") &&
          current.every(
            (step) =>
              step.status === "failed" || step.status === "cancelled" || step.status === "done",
          ) &&
          remaining.every(
            (step) =>
              step.status === "cancelled" &&
              step.error === undefined &&
              step.sessionId === undefined,
          )
        : raw.status === "held"
          ? current?.some((step) => step.status === "held") &&
            current.every(
              (step) =>
                step.status === "held" ||
                step.status === "cancelled" ||
                step.status === "done" ||
                step.status === "failed",
            ) &&
            remaining.every(
              (step) =>
                step.status === "cancelled" &&
                step.error === undefined &&
                step.sessionId === undefined,
            )
          : raw.status === "paused"
            ? first > 0 &&
              completed.filter((step) => step.status === "done").at(-1)?.pauseForReview === true &&
              groups
                .slice(first)
                .flat()
                .every((step) => step.status === "pending")
            : raw.status === "stopped"
              ? first >= 0 &&
                current.every(
                  (step) =>
                    step.status === "cancelled" ||
                    step.status === "done" ||
                    step.status === "skipped",
                ) &&
                remaining.every(
                  (step) =>
                    (step.status === "cancelled" || step.status === "skipped") &&
                    step.error === undefined &&
                    step.sessionId === undefined,
                )
              : (current?.every((step) => step.status === "pending") ||
                  (current?.some((step) => step.status === "running") &&
                    current.every(
                      (step) => step.status === "running" || step.status === "done",
                    ))) &&
                remaining.every((step) => step.status === "pending");
  if (!validOrder) throw new StorageError("invalid");
  if ((raw.status === "running" || raw.status === "paused") !== (raw.finishedAt === undefined))
    throw new StorageError("invalid");
  return {
    id: slugId(raw.id),
    startedAt: normalizeCreatedAt(raw.startedAt),
    status: raw.status,
    steps,
    ...(raw.finishedAt === undefined ? {} : { finishedAt: normalizeCreatedAt(raw.finishedAt) }),
  };
}
