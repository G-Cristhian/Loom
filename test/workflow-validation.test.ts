import { expect, it } from "vitest";
import {
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOW_PROMPT,
  MAX_WORKFLOW_STEPS,
} from "../src/workflows/workflow.js";
import { MAX_SCHEDULE_NAME, MAX_SCHEDULE_PROMPT } from "../src/schedules/schedule.js";
import {
  normalizeSavedWorkflow,
  normalizeWorkflow,
  workflowId,
} from "../src/workflows/workflow-validation.js";
import { workflowDate, workflowInput, workflowStep } from "./workflow-fixtures.js";

it("normalizes the name, preserves prompt text and exact placeholders, and omits an unset project", () => {
  const prompt = "  {{output}}\n{{Output}} {{ output }}\t{{output}}  ";
  const input = workflowInput({
    name: "  Review  ",
    steps: [
      workflowStep({ prompt }),
      workflowStep({ id: "step-two", projectId: "app", pauseForReview: true }),
    ],
  });
  expect(normalizeWorkflow(input)).toEqual({ ...input, name: "Review" });
  expect(normalizeWorkflow(input).steps[0]).not.toHaveProperty("projectId");
  expect(
    normalizeWorkflow(workflowInput({ steps: [workflowStep({ projectId: undefined })] })).steps[0],
  ).not.toHaveProperty("projectId");
});
it("shares schedule text limits and accepts their boundaries and twenty steps", () => {
  expect(MAX_WORKFLOW_NAME).toBe(MAX_SCHEDULE_NAME);
  expect(MAX_WORKFLOW_PROMPT).toBe(MAX_SCHEDULE_PROMPT);
  expect(MAX_WORKFLOW_STEPS).toBe(20);
  const input = workflowInput({
    name: "x".repeat(MAX_WORKFLOW_NAME),
    steps: Array.from({ length: 20 }, (_, i) =>
      workflowStep({ id: `step-${i}`, prompt: "x".repeat(MAX_WORKFLOW_PROMPT) }),
    ),
  });
  expect(normalizeWorkflow(input)).toEqual(input);
});
it.each([
  null,
  [],
  {},
  { name: "Review" },
  workflowInput({ name: "" }),
  workflowInput({ name: "  " }),
  workflowInput({ name: "x".repeat(MAX_WORKFLOW_NAME + 1) }),
  workflowInput({ name: "Bad\nname" }),
  workflowInput({ steps: [] }),
  workflowInput({ steps: Array.from({ length: 21 }, (_, i) => workflowStep({ id: `step-${i}` })) }),
  { ...workflowInput(), steps: "steps" },
  { ...workflowInput(), steps: [null] },
  { ...workflowInput(), steps: new Array(1) },
  workflowInput({ steps: [workflowStep(), workflowStep()] }),
  { ...workflowInput(), id: "spoof" },
  { ...workflowInput(), createdAt: workflowDate },
  { ...workflowInput(), run: true },
])("rejects malformed workflow input %#", (input) => {
  expect(() => normalizeWorkflow(input)).toThrowError("invalid");
});
it.each([
  { id: "" },
  { id: "../bad" },
  { id: "A" },
  { id: "a--b" },
  { id: "x".repeat(65) },
  { agentId: "" },
  { agentId: null },
  { agentId: "../bad" },
  { projectId: "" },
  { projectId: null },
  { projectId: "../bad" },
  { prompt: "" },
  { prompt: " \n\t" },
  { prompt: null },
  { prompt: 1 },
  { prompt: "x".repeat(MAX_WORKFLOW_PROMPT + 1) },
  { pauseForReview: undefined },
  { pauseForReview: "false" },
  { pauseForReview: 0 },
  { pauseForReview: null },
  { extra: true },
])("rejects invalid step fields %#", (change) => {
  expect(() =>
    normalizeWorkflow({ ...workflowInput(), steps: [{ ...workflowStep(), ...change }] }),
  ).toThrowError("invalid");
});
it("normalizes saved data without checking references, ignores the stored id and requires canonical dates", () => {
  const saved = {
    ...workflowInput({
      steps: [workflowStep({ agentId: "deleted-agent", projectId: "deleted-project" })],
    }),
    createdAt: workflowDate,
    updatedAt: workflowDate,
  };
  expect(normalizeSavedWorkflow(saved)).toEqual(saved);
  for (const id of [undefined, "different", "../invalid", null, 42])
    expect(normalizeSavedWorkflow({ ...saved, id })).toEqual(saved);
  for (const change of [
    { createdAt: undefined },
    { updatedAt: undefined },
    { updatedAt: "bad" },
    { createdAt: "2026-12-18" },
    { extra: true },
  ]) {
    expect(() => normalizeSavedWorkflow({ ...saved, ...change })).toThrowError("invalid");
  }
});
it.each([null, undefined, "", "../outside", "/absolute", "a/b", "A", "a--b", "a".repeat(65)])(
  "rejects invalid ids %j",
  (id) => {
    expect(() => workflowId(id)).toThrowError("invalid");
  },
);
