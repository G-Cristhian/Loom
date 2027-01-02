import { expect, it } from "vitest";
import { normalizeWorkflowRun } from "../src/workflows/workflow-run-validation.js";
import { pausedWorkflowRun, workflowDate, workflowRun } from "./workflow-fixtures.js";

it("accepts a paused done prefix and preserves only true review flags", () => {
  const run = pausedWorkflowRun();
  expect(normalizeWorkflowRun(run)).toEqual(run);
  expect(normalizeWorkflowRun(run).steps[1]).not.toHaveProperty("pauseForReview");
  run.steps[1] = {
    ...run.steps[1],
    status: "done",
    pauseForReview: true,
    sessionId: "session-two",
    response: "Second",
  };
  expect(normalizeWorkflowRun(run)).toEqual(run);
});
it("accepts a manually stopped done prefix followed by cancelled steps without requiring a pause flag", () => {
  const run = pausedWorkflowRun();
  run.status = "stopped";
  run.finishedAt = workflowDate;
  delete run.steps[0].pauseForReview;
  for (const step of run.steps.slice(1)) step.status = "cancelled";
  expect(normalizeWorkflowRun(run)).toEqual(run);
});
it.each([false, "true", 1, null, undefined])(
  "rejects the present review flag %j",
  (pauseForReview) => {
    const run = pausedWorkflowRun();
    expect(() =>
      normalizeWorkflowRun({
        ...run,
        steps: [{ ...run.steps[0], pauseForReview }, ...run.steps.slice(1)],
      }),
    ).toThrow();
  },
);
it.each([
  "finished",
  "no-pending",
  "no-done",
  "missing-flag",
  "earlier-flag",
  "running-step",
  "cancelled-step",
  "out-of-order",
  "unknown-run-key",
  "unknown-step-key",
])("rejects invalid paused runs: %s", (kind) => {
  const run = pausedWorkflowRun();
  if (kind === "finished") run.finishedAt = workflowDate;
  if (kind === "no-pending") run.steps = [run.steps[0]];
  if (kind === "no-done") run.steps = workflowRun().steps;
  if (kind === "missing-flag") delete run.steps[0].pauseForReview;
  if (kind === "earlier-flag")
    run.steps[1] = {
      ...run.steps[1],
      status: "done",
      sessionId: "session-two",
      response: "Second",
    };
  if (kind === "running-step") run.steps[1].status = "running";
  if (kind === "cancelled-step") run.steps[2].status = "cancelled";
  if (kind === "out-of-order") run.steps.reverse();
  if (kind === "unknown-run-key") Object.assign(run, { other: true });
  if (kind === "unknown-step-key") Object.assign(run.steps[0], { other: true });
  expect(() => normalizeWorkflowRun(run)).toThrow();
});
it.each(["no-finished", "pending", "running", "failed", "no-cancelled", "out-of-order"])(
  "rejects invalid stopped runs: %s",
  (kind) => {
    const run = pausedWorkflowRun();
    run.status = "stopped";
    run.finishedAt = workflowDate;
    for (const step of run.steps.slice(1)) step.status = "cancelled";
    if (kind === "no-finished") delete run.finishedAt;
    if (kind === "pending" || kind === "running") run.steps[1].status = kind;
    if (kind === "failed") run.steps[1] = { ...run.steps[1], status: "failed", error: "Failure" };
    if (kind === "no-done") run.steps.shift();
    if (kind === "no-cancelled") run.steps = [run.steps[0]];
    if (kind === "out-of-order") run.steps.reverse();
    expect(() => normalizeWorkflowRun(run)).toThrow();
  },
);
