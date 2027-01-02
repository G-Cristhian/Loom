import { expect, it } from "vitest";
import { S } from "../src/strings.js";
import { parallelGroups, parallelOutput } from "../src/workflows/parallel-groups.js";
import { normalizeWorkflow } from "../src/workflows/workflow-validation.js";
import { normalizeWorkflowRun } from "../src/workflows/workflow-run-validation.js";
import {
  workflowCondition,
  workflowDate,
  workflowInput,
  workflowRun,
  workflowStep,
} from "./workflow-fixtures.js";

const steps = (flags: boolean[]) =>
  flags.map((parallel, index) =>
    workflowStep({ id: `step-${index}`, ...(parallel ? { parallel: true } : {}) }),
  );

it.each([
  [[], []],
  [[false], [{ start: 0, end: 0 }]],
  [
    [true, true, false, false, true, false],
    [
      { start: 0, end: 2 },
      { start: 3, end: 3 },
      { start: 4, end: 5 },
    ],
  ],
  [
    [false, true],
    [
      { start: 0, end: 0 },
      { start: 1, end: 1 },
    ],
  ],
] as const)("groups maximal flag chains including incomplete drafts: %j", (flags, expected) => {
  expect(parallelGroups(steps([...flags]))).toEqual(expected);
});
it("keeps sequential output unchanged and labels parallel replies in step order", () => {
  expect(parallelOutput(["  One\n "], 2)).toBe("  One\n ");
  expect(parallelOutput(["  One\n ", "Two"], 2)).toBe(
    "Step 3 output:\n  One\n \n\nStep 4 output:\nTwo",
  );
});
it.each([
  [true, false],
  [false, true, false],
  [true, true, true, false],
  [true, false, true, false],
])("accepts parallel flags %j without adding off flags", (...flags) => {
  const input = workflowInput({ steps: steps(flags) });
  expect(normalizeWorkflow(input)).toEqual(input);
});
it("accepts a condition on a group start, targets at group starts and a pause on the last member", () => {
  const input = workflowInput({ steps: steps([false, true, false, true, false]) });
  input.steps[1].condition = workflowCondition({ onMatch: "step-1", onNoMatch: "step-3" });
  input.steps[2].pauseForReview = true;
  expect(normalizeWorkflow(input)).toEqual(input);
});
it.each([
  { flags: [false, true], field: "steps.1.parallel", message: S.workflows.parallel.errors.last },
  {
    flags: [true, true, true, true, false],
    field: "steps.0.parallel",
    message: S.workflows.parallel.errors.size,
  },
])("rejects invalid groups with an inline field: $field", ({ flags, field, message }) => {
  expect(() => normalizeWorkflow(workflowInput({ steps: steps(flags) }))).toThrow(
    expect.objectContaining({ code: "invalid", field, message }),
  );
});
it.each([false, null, 1, "true"])("rejects a non-true parallel flag: %j", (parallel) => {
  const input = workflowInput({ steps: steps([false, false]) });
  Object.assign(input.steps[0], { parallel });
  expect(() => normalizeWorkflow(input)).toThrow(
    expect.objectContaining({ field: "steps.0.parallel" }),
  );
});
it("refuses a condition on an inner member and pause before the last member", () => {
  const input = workflowInput({ steps: steps([false, true, false]) });
  input.steps[2].condition = workflowCondition();
  expect(() => normalizeWorkflow(input)).toThrow(
    expect.objectContaining({
      field: "steps.2.condition",
      message: S.workflows.parallel.errors.condition,
    }),
  );
  delete input.steps[2].condition;
  input.steps[1].pauseForReview = true;
  expect(() => normalizeWorkflow(input)).toThrow(
    expect.objectContaining({
      field: "steps.1.pauseForReview",
      message: S.workflows.parallel.errors.pause,
    }),
  );
});
it.each(["onMatch", "onNoMatch"] as const)(
  "refuses routes into the middle of a group: %s",
  (key) => {
    const input = workflowInput({ steps: steps([false, false, true, false]) });
    input.steps[1].condition = workflowCondition({ [key]: "step-3" });
    expect(() => normalizeWorkflow(input)).toThrow(
      expect.objectContaining({
        field: `steps.1.condition.${key}`,
        message: "Step 4 runs in parallel with step 3. Route to step 3 instead.",
      }),
    );
  },
);
it("loads older workflows and runs with no new fields", () => {
  expect(normalizeWorkflow(workflowInput())).toEqual(workflowInput());
  expect(normalizeWorkflowRun(workflowRun())).toEqual(workflowRun());
});
it.each(["running", "done", "failed", "paused", "stopped"] as const)(
  "round trips a parallel %s snapshot",
  (status) => {
    const run = workflowRun({ status });
    run.steps[0].parallel = true;
    if (status === "running") {
      run.steps[0].status = "running";
      run.steps[1].status = "running";
    } else if (status === "failed") {
      Object.assign(run.steps[0], {
        status: "cancelled",
        error: S.workflows.runErrors.parallelCancelled(2),
        sessionId: "cancelled-session",
      });
      Object.assign(run.steps[1], {
        status: "failed",
        error: "Failure",
        sessionId: "failed-session",
      });
      run.steps[2].status = "cancelled";
    } else {
      for (const step of run.steps.slice(0, 2))
        Object.assign(step, { status: "done", sessionId: step.stepId, response: step.stepId });
      run.steps[1].pauseForReview = true;
      if (status === "done")
        Object.assign(run.steps[2], { status: "done", sessionId: "last", response: "Last" });
      if (status === "stopped") run.steps[2].status = "cancelled";
    }
    if (status !== "paused" && status !== "running") run.finishedAt = workflowDate;
    expect(normalizeWorkflowRun(run)).toEqual(run);
  },
);
it.each([
  "running-outside-group",
  "pause-mid-group",
  "partial-skip",
  "failed-still-running",
  "cancelled-response",
  "false-flag",
  "last-flag",
])("refuses inconsistent parallel snapshots: %s", (kind) => {
  const run = workflowRun();
  run.steps[0].parallel = true;
  if (kind === "running-outside-group") {
    run.steps[0].status = "running";
    run.steps[1].status = "running";
    run.steps[2].status = "running";
  }
  if (kind === "pause-mid-group") {
    run.status = "paused";
    Object.assign(run.steps[0], {
      status: "done",
      sessionId: "first",
      response: "First",
      pauseForReview: true,
    });
  }
  if (kind === "partial-skip") run.steps[1].status = "skipped";
  if (kind === "failed-still-running" || kind === "cancelled-response") {
    run.status = "failed";
    run.finishedAt = workflowDate;
    Object.assign(run.steps[0], { status: "failed", error: "Failure" });
    run.steps[2].status = "cancelled";
    Object.assign(
      run.steps[1],
      kind === "failed-still-running"
        ? { status: "running" }
        : { status: "cancelled", error: "Cancelled", response: "Partial" },
    );
  }
  if (kind === "false-flag") Object.assign(run.steps[0], { parallel: false });
  if (kind === "last-flag") run.steps[2].parallel = true;
  expect(() => normalizeWorkflowRun(run)).toThrow();
});
