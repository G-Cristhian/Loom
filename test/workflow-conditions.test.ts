import { expect, it } from "vitest";
import { StorageError } from "../src/storage-result.js";
import { S } from "../src/strings.js";
import { normalizeWorkflow } from "../src/workflows/workflow-validation.js";
import { normalizeWorkflowRun } from "../src/workflows/workflow-run-validation.js";
import {
  workflowCondition,
  workflowDate,
  workflowInput,
  workflowRun,
  workflowStep,
} from "./workflow-fixtures.js";

const input = (condition: unknown) => ({
  ...workflowInput(),
  steps: [
    workflowStep({ id: "one" }),
    { ...workflowStep({ id: "two" }), condition },
    workflowStep({ id: "three" }),
  ],
});

it.each(["text", "regex"] as const)(
  "accepts and trims a %s condition with an omitted no-match target",
  (mode) => {
    const condition = workflowCondition({ mode, pattern: "  approved\t[0-9]+  " });
    const normalized = normalizeWorkflow(input(condition));
    expect(normalized.steps[1].condition).toEqual({ ...condition, pattern: "approved\t[0-9]+" });
    expect(normalized.steps[1].condition).not.toHaveProperty("onNoMatch");
  },
);
it.each(["two", "three", "end"])(
  "accepts either route to %s, including continuing to this step",
  (target) => {
    const workflow = input(
      workflowCondition({ onMatch: target, onNoMatch: target, ignoreCase: false }),
    );
    expect(normalizeWorkflow(workflow)).toEqual(workflow);
  },
);
it("accepts the 500 character pattern boundary", () => {
  const workflow = input(workflowCondition({ pattern: "x".repeat(500) }));
  expect(normalizeWorkflow(workflow)).toEqual(workflow);
});
it("refuses a condition on the first step with a field error", () => {
  const workflow = workflowInput({ steps: [workflowStep({ condition: workflowCondition() })] });
  expect(() => normalizeWorkflow(workflow)).toThrowError(S.workflows.condition.errors.firstStep);
  try {
    normalizeWorkflow(workflow);
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    expect(error).toMatchObject({ code: "invalid", field: "steps.0.condition" });
  }
});
it.each([
  "",
  "  \t ",
  "x".repeat(501),
  "\napproved",
  "approved\r",
  "a\u0000b",
  "a\u0008b",
  "a\u000bb",
  "a\u001fb",
  "a\u007fb",
  "a\u0085b",
  "a\u009fb",
])("refuses invalid pattern %#", (pattern) => {
  expect(() => normalizeWorkflow(input(workflowCondition({ pattern })))).toThrowError(
    S.workflows.condition.errors.pattern(500),
  );
});
it.each(["[", "(", "*", "(?<name>a)(?<name>b)"])("refuses invalid regex %s", (pattern) => {
  expect(() =>
    normalizeWorkflow(input(workflowCondition({ mode: "regex", pattern }))),
  ).toThrowError(S.workflows.condition.errors.regex);
});
it.each(["onMatch", "onNoMatch"] as const)(
  "refuses unknown and backward %s targets and names both steps",
  (key) => {
    expect(() => normalizeWorkflow(input(workflowCondition({ [key]: "deleted" })))).toThrowError(
      S.workflows.condition.errors.target,
    );
    const workflow = workflowInput({
      steps: ["one", "two", "three", "four"].map((id) => workflowStep({ id })),
    });
    workflow.steps[3].condition = workflowCondition({ [key]: "two" });
    expect(() => normalizeWorkflow(workflow)).toThrowError(
      "Step 4 can't route back to step 2. That would make a loop.",
    );
    try {
      normalizeWorkflow(workflow);
    } catch (error) {
      expect(error).toMatchObject({ code: "invalid", field: `steps.3.condition.${key}` });
    }
  },
);
it.each([
  null,
  [],
  "approved",
  {},
  { ...workflowCondition(), extra: true },
  ...[
    { mode: "glob" },
    { mode: undefined },
    { pattern: null },
    { pattern: 42 },
    { ignoreCase: "true" },
    { ignoreCase: undefined },
    { onMatch: undefined },
    { onMatch: null },
    { onMatch: "" },
    { onNoMatch: null },
    { onNoMatch: 1 },
    { onNoMatch: "" },
  ].map((change) => ({ ...workflowCondition(), ...change })),
])("refuses malformed condition %#", (condition) => {
  expect(() => normalizeWorkflow(input(condition))).toThrow(StorageError);
});
it("loads older workflows and runs without adding condition or route fields", () => {
  expect(normalizeWorkflow(workflowInput())).toEqual(workflowInput());
  expect(normalizeWorkflowRun(workflowRun())).toEqual(workflowRun());
});

function branchedRun() {
  const run = workflowRun();
  run.steps[0] = {
    ...run.steps[0],
    status: "done",
    response: "Approved",
    sessionId: "session-one",
  };
  run.steps[1] = {
    ...run.steps[1],
    status: "skipped",
    condition: workflowCondition({ onMatch: "three" }),
    route: "match",
  };
  run.steps[2].condition = workflowCondition({ onMatch: "three" });
  return run;
}
it.each(["running", "paused", "done", "failed", "stopped"] as const)(
  "loads a %s run containing skipped steps and condition snapshots",
  (status) => {
    const run = branchedRun();
    run.status = status;
    if (status === "paused") run.steps[0].pauseForReview = true;
    if (status === "done")
      run.steps[2] = {
        ...run.steps[2],
        route: "noMatch",
        status: "done",
        response: "Done",
        sessionId: "session-three",
      };
    if (status === "failed") run.steps[2] = { ...run.steps[2], status: "failed", error: "Failed" };
    if (status === "stopped") run.steps[2].status = "cancelled";
    if (status !== "running" && status !== "paused") run.finishedAt = workflowDate;
    expect(normalizeWorkflowRun(run)).toEqual(run);
  },
);
it("accepts a done run with a skipped final step and an unchecked skipped condition", () => {
  const run = branchedRun();
  run.status = "done";
  run.finishedAt = workflowDate;
  run.steps[2].status = "skipped";
  expect(normalizeWorkflowRun(run)).toEqual(run);
});
it.each([
  { route: "other" },
  { route: null },
  { route: "match", condition: undefined },
  { sessionId: "unexpected" },
  { response: "unexpected" },
  { error: "unexpected" },
  { condition: { ...workflowCondition(), extra: true } },
])("refuses malformed skipped run fields %#", (change) => {
  const run = branchedRun();
  Object.assign(run.steps[1], change);
  expect(() => normalizeWorkflowRun(run)).toThrow(StorageError);
});
it("refuses backward targets in run snapshots", () => {
  const run = branchedRun();
  run.steps[1].condition!.onNoMatch = "one";
  expect(() => normalizeWorkflowRun(run)).toThrowError(S.workflows.condition.errors.loop(2, 1));
});

it.each(["condition", "route", "condition-and-route", "skipped"] as const)(
  "refuses %s on run step 0",
  (kind) => {
    const run = workflowRun();
    if (kind === "condition" || kind === "condition-and-route")
      run.steps[0].condition = workflowCondition();
    if (kind === "route" || kind === "condition-and-route") run.steps[0].route = "match";
    if (kind === "skipped") run.steps[0].status = "skipped";
    expect(() => normalizeWorkflowRun(run)).toThrow(StorageError);
  },
);
it("refuses a route on a pending step with a condition", () => {
  const run = branchedRun();
  run.steps[2].route = "noMatch";
  expect(() => normalizeWorkflowRun(run)).toThrow(StorageError);
});
it("refuses skipped steps after a failed step", () => {
  const run = workflowRun({ status: "failed", finishedAt: workflowDate });
  run.steps[0] = { ...run.steps[0], status: "failed", error: "Failed" };
  run.steps[1].status = "skipped";
  run.steps[2].status = "cancelled";
  expect(() => normalizeWorkflowRun(run)).toThrow(StorageError);
});
