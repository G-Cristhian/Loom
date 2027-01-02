// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { screenCopy } from "../ui/src/screen-copy";
import { S } from "../src/strings.js";
import {
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOW_PROMPT,
  MAX_WORKFLOW_STEPS,
  type WorkflowInput,
} from "../src/workflows/workflow.js";
import { NEW_WORKFLOW_ROUTE, parseWorkflowRoute, workflowPath } from "../ui/src/lib/hash-router";
import { button, installFakeBridge, textbox } from "./fake-bridge.js";
import { deferred, draft, savedAgent } from "./agent-fixtures.js";
import {
  pausedWorkflowRun,
  workflowCondition,
  workflowInput,
  workflowStep,
  workflowRun,
  workflowDate,
} from "./workflow-fixtures.js";

const text = S.workflows;
afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.restoreAllMocks();
});
async function fixture() {
  const f = await installFakeBridge([savedAgent()], [{ name: "App", type: "code" }]);
  const open = (route = "#/workflows") => {
    history.replaceState(null, "", route);
    return render(createElement(App));
  };
  return { ...f, open, user: userEvent.setup() };
}
async function editing(input: Partial<WorkflowInput> = {}) {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput(input));
  f.open(workflowPath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
  return { ...f, saved };
}
const group = (position: number) => screen.getByRole("group", { name: text.step(position) });
const step = (position: number) => within(group(position));
const prompt = (position: number) =>
  screen.getByRole("textbox", { name: text.form.prompt(position) }) as HTMLTextAreaElement;
const list = () => within(screen.getByRole("complementary", { name: text.title }));
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;

it("uses schedule-shaped routes with distinct prefixes", () => {
  expect(parseWorkflowRoute("#/workflows")).toEqual({ id: "", editing: false });
  expect(parseWorkflowRoute(NEW_WORKFLOW_ROUTE)).toEqual({ id: "new", editing: false });
  expect(parseWorkflowRoute(workflowPath("review"))).toEqual({ id: "review", editing: false });
  expect(parseWorkflowRoute("#/workflows-other")).toBeNull();
  expect(parseWorkflowRoute("#/schedules")).toBeNull();
});
it("shows the empty state and opens a new workflow with one blank step and pause off", async () => {
  const f = await fixture();
  f.open();
  await screen.findByText(text.empty);
  expect(screen.getByText(text.emptyHint)).toBeTruthy();
  await f.user.click(list().getByRole("link", { name: text.new }));
  expect(await screen.findByRole("textbox", { name: text.form.name })).toBeTruthy();
  expect(location.hash).toBe(NEW_WORKFLOW_ROUTE);
  expect(prompt(1).value).toBe("");
  expect(
    screen.getByRole("checkbox", { name: text.form.pause(1) }).getAttribute("aria-checked"),
  ).toBe("false");
  for (const label of [text.removeStepLabel(1), text.moveStepUp(1), text.moveStepDown(1)])
    expect(disabled(step(1).getByRole("button", { name: label }))).toBe(true);
  expect(screen.getByText(text.firstOutputHint)).toBeTruthy();
  expect(screen.queryByText(text.outputHint)).toBeNull();
  expect(screen.getByText(text.pauseHint)).toBeTruthy();
  expect(screen.queryByRole("button", { name: S.schedules.controls.runNow })).toBeNull();
});
it("creates two steps with independent pickers, exact prompts and pause settings, then edits and clears the project", async () => {
  const f = await fixture();
  f.open(NEW_WORKFLOW_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  await f.user.type(textbox(text.form.name), "Two steps");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(1) }), "ada");
  fireEvent.change(prompt(1), { target: { value: "  Start {{output}}  " } });
  await f.user.click(button(text.addStep));
  expect(document.activeElement).toBe(group(2));
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(2) }), "ada");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(2) }), "app");
  fireEvent.change(prompt(2), { target: { value: "Continue {{output}} and {{Output}}" } });
  await f.user.click(screen.getByRole("checkbox", { name: text.form.pause(2) }));
  expect(step(1).getByText(text.firstOutputHint)).toBeTruthy();
  expect(step(2).getByText(text.outputHint)).toBeTruthy();
  await f.user.click(button(text.form.save));
  await waitFor(() => expect(location.hash).toBe(workflowPath("two-steps")));
  const saved = (await f.workflowStore.list())[0];
  expect(saved.steps).toEqual([
    {
      id: expect.any(String),
      agentId: "ada",
      prompt: "  Start {{output}}  ",
      pauseForReview: false,
    },
    {
      id: expect.any(String),
      agentId: "ada",
      projectId: "app",
      prompt: "Continue {{output}} and {{Output}}",
      pauseForReview: true,
    },
  ]);
  expect(new Set(saved.steps.map((step) => step.id)).size).toBe(2);
  expect(list().getByText(/2 steps/)).toBeTruthy();
  expect(list().getByText(text.updated(saved.updatedAt))).toBeTruthy();
  expect(list().getByRole("link", { name: saved.name }).getAttribute("aria-current")).toBe("page");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(2) }), "");
  await f.user.click(screen.getByRole("checkbox", { name: text.form.pause(2) }));
  fireEvent.change(textbox(text.form.name), { target: { value: "Renamed" } });
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  const updated = await f.workflowStore.get(saved.id);
  expect(updated?.name).toBe("Renamed");
  expect(updated?.steps[1]).toEqual({
    ...saved.steps[1],
    projectId: undefined,
    pauseForReview: false,
  });
  expect(updated?.steps[1]).not.toHaveProperty("projectId");
  expect(f.workflows.create).toHaveBeenCalledTimes(1);
  expect(f.workflows.update).toHaveBeenCalledTimes(1);
});
it("moves steps with the keyboard, follows focus and announces positions while preserving ids and settings", async () => {
  const steps = [
    workflowStep({ prompt: "First" }),
    workflowStep({ id: "second", prompt: "Second", projectId: "app", pauseForReview: true }),
    workflowStep({ id: "third", prompt: "Third" }),
  ];
  const f = await editing({ steps });
  screen.getByRole("button", { name: text.moveStepUp(2) }).focus();
  await f.user.keyboard("{Enter}");
  expect([prompt(1).value, prompt(2).value, prompt(3).value]).toEqual(["Second", "First", "Third"]);
  expect(document.activeElement).toBe(group(1));
  expect(within(textbox(text.form.name).closest("form")!).getByRole("status").textContent).toBe(
    text.moved(2, 1),
  );
  expect(
    within(textbox(text.form.name).closest("form")!).getByRole("status").getAttribute("aria-live"),
  ).toBe("polite");
  expect(disabled(screen.getByRole("button", { name: text.moveStepUp(1) }))).toBe(true);
  expect(step(1).getByText(text.firstOutputHint)).toBeTruthy();
  screen.getByRole("button", { name: text.moveStepDown(1) }).focus();
  await f.user.keyboard(" ");
  expect(document.activeElement).toBe(button(text.moveStepDown(2)));
  expect(within(textbox(text.form.name).closest("form")!).getByRole("status").textContent).toBe(
    text.moved(1, 2),
  );
  await f.user.click(screen.getByRole("button", { name: text.moveStepDown(2) }));
  expect(document.activeElement).toBe(group(3));
  expect(within(textbox(text.form.name).closest("form")!).getByRole("status").textContent).toBe(
    text.moved(2, 3),
  );
  expect(disabled(screen.getByRole("button", { name: text.moveStepDown(3) }))).toBe(true);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual([steps[0], steps[2], steps[1]]);
});
it("limits adding to twenty steps, allows removing, and keeps one step", async () => {
  const f = await editing({
    steps: Array.from({ length: 19 }, (_, i) => workflowStep({ id: `step-${i}` })),
  });
  await f.user.click(button(text.addStep));
  expect(button(text.addStep).disabled).toBe(true);
  expect(screen.getByText(text.stepLimit(MAX_WORKFLOW_STEPS))).toBeTruthy();
  await f.user.click(screen.getByRole("button", { name: text.removeStepLabel(20) }));
  expect(document.activeElement).toBe(group(19));
  expect(button(text.addStep).disabled).toBe(false);
  expect(screen.queryByText(text.stepLimit(MAX_WORKFLOW_STEPS))).toBeNull();
});
it("replaces the live announcement content for two identical moves", async () => {
  const f = await editing({ steps: [workflowStep(), workflowStep({ id: "second" })] });
  const status = within(textbox(text.form.name).closest("form")!).getByRole("status");
  const emptyAnnouncement = status.firstElementChild;
  await f.user.click(button(text.moveStepUp(2)));
  const firstAnnouncement = status.firstElementChild;
  expect(firstAnnouncement).not.toBe(emptyAnnouncement);
  expect(firstAnnouncement?.textContent).toBe(text.moved(2, 1));
  await f.user.click(button(text.moveStepUp(2)));
  expect(within(textbox(text.form.name).closest("form")!).getByRole("status")).toBe(status);
  expect(status.firstElementChild).not.toBe(firstAnnouncement);
  expect(firstAnnouncement?.isConnected).toBe(false);
  expect(status.textContent).toBe(text.moved(2, 1));
});
it("keeps focus on Move up in the moved step until it reaches the first position", async () => {
  const f = await editing({
    steps: [
      workflowStep(),
      workflowStep({ id: "second" }),
      workflowStep({ id: "third", prompt: "Third" }),
    ],
  });
  const moveUp = button(text.moveStepUp(3));
  moveUp.focus();
  await f.user.keyboard("{Enter}");
  expect(prompt(2).value).toBe("Third");
  expect(document.activeElement).toBe(moveUp);
  expect(moveUp).toBe(button(text.moveStepUp(2)));
  expect(moveUp.disabled).toBe(false);
  await f.user.keyboard("{Enter}");
  expect(prompt(1).value).toBe("Third");
  expect(moveUp.disabled).toBe(true);
  expect(document.activeElement).toBe(group(1));
});
it.each(["app", undefined])(
  "leaves without a guard after restoring the original project %j",
  async (projectId) => {
    const f = await editing({ steps: [workflowStep({ projectId })] });
    const project = screen.getByRole("combobox", { name: text.form.project(1) });
    await f.user.selectOptions(project, projectId ? "" : "app");
    await f.user.selectOptions(project, projectId ?? "");
    await f.user.click(list().getByRole("link", { name: text.new }));
    await screen.findByRole("heading", { name: text.new });
    expect(location.hash).toBe(NEW_WORKFLOW_ROUTE);
    expect(screen.queryByRole("dialog", { name: S.builder.leaveTitle })).toBeNull();
    expect(f.workflows.update).not.toHaveBeenCalled();
  },
);
it("removes a step and persists the remaining step with its stable id", async () => {
  const steps = [workflowStep(), workflowStep({ id: "second", prompt: "Keep" })];
  const f = await editing({ steps });
  await f.user.click(screen.getByRole("button", { name: text.removeStepLabel(1) }));
  expect(prompt(1).value).toBe("Keep");
  expect(document.activeElement).toBe(group(1));
  expect(disabled(screen.getByRole("button", { name: text.removeStepLabel(1) }))).toBe(true);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual([steps[1]]);
});
it("loads deleted references with warnings and allows other edits until the user replaces them", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(
    workflowInput({ steps: [workflowStep({ projectId: "app" })] }),
  );
  await f.store.delete("ada");
  await f.projectStore.delete("app");
  await f.store.save(draft("Grace"));
  f.open(workflowPath(saved.id));
  await screen.findByText(text.agentDeleted);
  await screen.findByText(text.projectDeleted);
  expect(prompt(1).value).toBe(saved.steps[0].prompt);
  expect(step(1).getByRole("option", { name: text.missingAgent("ada") })).toBeTruthy();
  fireEvent.change(textbox(text.form.name), { target: { value: "Other edits" } });
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(saved.id))?.steps).toEqual(saved.steps);
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(1) }), "grace");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(1) }), "");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(saved.id))?.steps).toEqual([
    workflowStep({ agentId: "grace" }),
  ]);
  expect(screen.queryByText(text.agentDeleted)).toBeNull();
  expect(screen.queryByText(text.projectDeleted)).toBeNull();
});
it("shows inline required errors and focuses the first invalid field", async () => {
  const f = await fixture();
  f.open(NEW_WORKFLOW_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  await f.user.click(button(text.form.save));
  expect(screen.getByText(text.nameError(MAX_WORKFLOW_NAME))).toBeTruthy();
  expect(screen.getByText(text.promptError(MAX_WORKFLOW_PROMPT))).toBeTruthy();
  expect(textbox(text.form.name).getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(textbox(text.form.name));
  expect(
    screen.getByRole("combobox", { name: text.form.agent(1) }).getAttribute("aria-invalid"),
  ).toBe("true");
  expect(f.workflows.create).not.toHaveBeenCalled();
});
it.each(["name", "prompt"] as const)(
  "shows overlong and whitespace-only %s errors without saving",
  async (field) => {
    const f = await editing();
    const target = field === "name" ? textbox(text.form.name) : prompt(1);
    const max = field === "name" ? MAX_WORKFLOW_NAME : MAX_WORKFLOW_PROMPT;
    expect(target.maxLength).toBe(max);
    for (const value of ["x".repeat(max + 1), "   "]) {
      fireEvent.change(target, { target: { value } });
      await f.user.click(button(text.form.save));
      expect(target.getAttribute("aria-invalid")).toBe("true");
    }
    expect(f.workflows.update).not.toHaveBeenCalled();
  },
);
it("guards leaving via navigation and workflow links, supports staying and discarding, and clears dirty after save", async () => {
  const f = await editing();
  fireEvent.change(prompt(1), { target: { value: "Changed" } });
  await f.user.click(screen.getByRole("link", { name: S.nav.agents }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await f.user.click(button(S.builder.stay));
  expect(location.hash).toBe(workflowPath(f.saved.id));
  expect(prompt(1).value).toBe("Changed");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  await f.user.click(list().getByRole("link", { name: text.new }));
  await screen.findByRole("heading", { name: text.new });
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.click(button(text.addStep));
  await f.user.click(list().getByRole("link", { name: f.saved.name }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await f.user.click(button(S.builder.discard));
  await waitFor(() => expect(prompt(1).value).toBe("Changed"));
  expect(screen.queryByRole("group", { name: text.step(2) })).toBeNull();
});
it("confirms deletion through App, supports cancel, reports errors and retries to the workflows list", async () => {
  const f = await editing();
  await f.user.click(button(text.form.delete));
  let dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  expect(within(dialog).getByText(f.saved.name)).toBeTruthy();
  await f.user.click(within(dialog).getByRole("button", { name: S.builder.cancel }));
  expect(f.workflows.delete).not.toHaveBeenCalled();
  fireEvent.change(prompt(1), { target: { value: "Unsaved" } });
  await f.user.click(button(text.form.delete));
  dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  f.workflows.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete }));
  await screen.findByText(text.deleteError);
  expect(await f.workflowStore.get(f.saved.id)).toBeTruthy();
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete }));
  await screen.findByText(text.empty);
  expect(location.hash).toBe("#/workflows");
  expect(await f.workflowStore.list()).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("shows loading, retries a list error, and shows not found only after loading succeeds", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.list>>>();
  f.workflows.list.mockReturnValueOnce(pending.promise);
  f.open(workflowPath("missing"));
  expect(screen.getByText(text.loading)).toBeTruthy();
  expect(screen.queryByText(text.notFound)).toBeNull();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(screen.getByText(text.loadError)).toBeTruthy();
  expect(screen.queryByText(text.notFound)).toBeNull();
  await f.user.click(button(S.common.retry));
  expect(await screen.findByText(text.notFound)).toBeTruthy();
  expect(f.workflows.list).toHaveBeenCalledTimes(2);
});
it("lists a saved workflow without selecting it and opens it for editing", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  f.open();
  await screen.findByText(screenCopy.allWorkflows);
  expect(list().getByText(/1 step/)).toBeTruthy();
  await f.user.click(list().getByRole("link", { name: saved.name }));
  await screen.findByRole("heading", { name: screenCopy.workflowSteps });
  expect(prompt(1).value).toBe(saved.steps[0].prompt);
});
it.each(["agents", "projects"] as const)(
  "retries %s load errors without treating unknown references as deleted",
  async (kind) => {
    const f = await fixture();
    const saved = await f.workflowStore.create(
      workflowInput({ steps: [workflowStep({ projectId: "app" })] }),
    );
    const load = kind === "agents" ? f.list : f.projects.list;
    load.mockResolvedValueOnce({ ok: false, code: "storage" });
    f.open(workflowPath(saved.id));
    await screen.findByText(text.resourcesError);
    expect(button(text.form.save).disabled).toBe(true);
    expect(
      screen.queryByText(kind === "agents" ? text.agentDeleted : text.projectDeleted),
    ).toBeNull();
    await f.user.click(button(S.common.retry));
    await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
    expect(screen.queryByText(text.resourcesError)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  },
);
it("preserves the draft on failed saves and prevents duplicate saves while one is pending", async () => {
  const f = await editing();
  fireEvent.change(prompt(1), { target: { value: "Changed" } });
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.update>>>();
  f.workflows.update.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.form.save));
  expect(button(text.form.save).disabled).toBe(true);
  await f.user.click(button(text.form.save));
  expect(f.workflows.update).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  await screen.findByText(text.saveError);
  expect(prompt(1).value).toBe("Changed");
  f.workflows.update.mockResolvedValueOnce({ ok: false, code: "invalid" });
  await f.user.click(button(text.form.save));
  await screen.findByText(text.invalidError);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[0].prompt).toBe("Changed");
});

it("disables Run on new pages and dirty forms, enables it after saving and prevents duplicate starts", async () => {
  const f = await editing();
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  fireEvent.change(prompt(1), { target: { value: "Changed" } });
  expect(button(text.run).disabled).toBe(true);
  await f.user.click(button(text.form.save));
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.run>>>();
  f.workflows.run.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.run));
  expect(button(text.run).disabled).toBe(true);
  expect(button(text.form.delete).disabled).toBe(true);
  await f.user.click(button(text.run));
  expect(f.workflows.run).toHaveBeenCalledExactlyOnceWith(f.saved.id);
  await act(async () => pending.resolve({ ok: true, value: { ok: true, runId: "run-one" } }));
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  await f.user.click(list().getByRole("link", { name: text.new }));
  expect(await screen.findByRole("textbox", { name: text.form.name })).toBeTruthy();
  expect(button(text.run).disabled).toBe(true);
});
it("renders live step status, errors, cancellations and session links with concise announcements", async () => {
  const f = await editing();
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  const run = workflowRun();
  act(() => f.emitWorkflowRunChanged({ workflowId: "other", run }));
  expect(screen.queryByRole("region", { name: text.latestRun })).toBeNull();
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }));
  expect(button(text.run).disabled).toBe(true);
  expect(button(text.form.delete).disabled).toBe(true);
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  expect(latest.getAllByText(text.status.pending)).toHaveLength(3);
  expect(latest.getAllByText("Ada")).toHaveLength(3);
  const progress = screen.getByRole("status", { name: text.progress });
  expect(progress.getAttribute("aria-live")).toBe("polite");
  expect(progress.getAttribute("aria-atomic")).toBe("true");
  run.steps[0] = { ...run.steps[0], status: "running" };
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }));
  expect(latest.getByText(text.status.running)).toBeTruthy();
  expect(progress.textContent).toBe(text.announcement(1, text.status.running));
  const mutations = vi.fn();
  const observer = new MutationObserver(mutations);
  observer.observe(progress, { childList: true, subtree: true, characterData: true });
  run.steps[0].sessionId = "saved-session";
  await act(async () =>
    f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }),
  );
  expect(mutations).not.toHaveBeenCalled();
  observer.disconnect();
  expect(
    latest.getByRole("link", { name: S.schedules.history.openSession }).getAttribute("href"),
  ).toBe("#/sessions/saved-session");
  run.steps[0].status = "done";
  run.steps[0].response = "Reply";
  run.steps[1] = { ...run.steps[1], status: "failed", error: S.workflows.runErrors.promptTooLong };
  run.steps[2].status = "cancelled";
  run.status = "failed";
  run.finishedAt = workflowDate;
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }));
  expect(latest.getByText(text.status.done)).toBeTruthy();
  expect(latest.getByText(text.status.failed)).toBeTruthy();
  expect(latest.getByText(text.status.cancelled)).toBeTruthy();
  expect(latest.getByText(S.workflows.runErrors.promptTooLong)).toBeTruthy();
  expect(progress.textContent).toBe(
    [
      text.announcement(1, text.status.done),
      text.announcement(2, text.status.failed),
      text.cancelledSteps(1),
      text.runAnnouncement(text.status.failed),
    ].join(" "),
  );
  expect(button(text.run).disabled).toBe(false);
  expect(button(text.form.delete).disabled).toBe(false);
});
it("labels blocked-only workflow steps in the latest run and history", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  const run = workflowRun({
    status: "done",
    finishedAt: workflowDate,
    steps: [
      {
        stepId: "one",
        agentId: "ada",
        prompt: "Prompt",
        status: "done",
        sessionId: "blocked-session",
        response: "Reply",
        guardrail: { rules: [], held: false, blocked: ["Private"] },
      },
    ],
  });
  await f.workflowStore.writeRun(saved.id, run, saved.createdAt);
  f.open(workflowPath(saved.id));
  await screen.findByRole("region", { name: S.schedules.history.count(1) });
  const history = screen.getByRole("region", { name: S.schedules.history.count(1) });
  await f.user.click(history.querySelector("summary")!);
  for (const panel of [history, screen.getByRole("region", { name: text.latestRun })]) {
    expect(within(panel).getByText(S.sessions.trace.guardrailOutcomes.blocked)).toBeTruthy();
    expect(within(panel).getByText(S.guardrails.blocked("Private"))).toBeTruthy();
    expect(within(panel).queryByText(S.guardrails.flaggedStatus)).toBeNull();
  }
});
it("loads newest-first history, expands each run and disables controls for a saved active run", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  const earlier = workflowRun({
    status: "done",
    finishedAt: workflowDate,
    steps: [
      {
        stepId: "one",
        agentId: "ada",
        prompt: "Prompt",
        status: "done",
        sessionId: "old-session",
        response: "Reply",
      },
    ],
  });
  const latest = workflowRun({ id: "latest", startedAt: "2026-12-19T00:00:00.000Z" });
  latest.steps[0].status = "running";
  await f.workflowStore.writeRun(saved.id, earlier, saved.createdAt);
  await f.workflowStore.writeRun(saved.id, latest, saved.createdAt);
  f.open(workflowPath(saved.id));
  await screen.findByRole("region", { name: S.schedules.history.count(2) });
  await waitFor(() => expect(screen.getByRole("region", { name: text.latestRun })).toBeTruthy());
  expect(button(text.run).disabled).toBe(true);
  expect(button(text.form.delete).disabled).toBe(true);
  const history = screen.getByRole("region", { name: S.schedules.history.count(2) });
  const details = history.querySelectorAll("details");
  expect(details).toHaveLength(2);
  expect(details[0].querySelector("time")?.dateTime).toBe(latest.startedAt);
  expect(details[1].open).toBe(false);
  await f.user.click(details[1].querySelector("summary")!);
  expect(details[1].open).toBe(true);
  expect(
    within(details[1])
      .getByRole("link", { name: S.schedules.history.openSession })
      .getAttribute("href"),
  ).toBe("#/sessions/old-session");
});
it.each(["notFound", "alreadyRunning", "limit", "notRunning"] as const)(
  "shows the %s run rejection",
  async (reason) => {
    const f = await editing();
    await waitFor(() => expect(button(text.run).disabled).toBe(false));
    f.workflows.run.mockResolvedValueOnce({ ok: true, value: { ok: false, reason } });
    await f.user.click(button(text.run));
    await screen.findByText(text.runReasons[reason]);
  },
);
it("keeps Run disabled and Delete enabled on history read failure and retries without losing the draft", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  f.workflows.listRuns.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(workflowPath(saved.id));
  await screen.findByText(S.schedules.history.loadError);
  expect(button(text.run).disabled).toBe(true);
  expect(button(text.form.delete).disabled).toBe(false);
  await f.user.click(button(S.common.retry));
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  f.workflows.run.mockRejectedValueOnce(new Error());
  await f.user.click(button(text.run));
  await screen.findByText(text.runError);
});
it("keeps live status newer than a pending history read and unsubscribes on navigation", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.listRuns>>>();
  f.workflows.listRuns.mockReturnValueOnce(pending.promise);
  f.open(workflowPath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  const old = workflowRun();
  const newer = structuredClone(old);
  newer.steps[0].status = "running";
  act(() => f.emitWorkflowRunChanged({ workflowId: saved.id, run: newer }));
  await act(async () => pending.resolve({ ok: true, value: [old] }));
  expect(
    within(screen.getByRole("region", { name: text.latestRun })).getByText(text.status.running),
  ).toBeTruthy();
  expect(button(text.run).disabled).toBe(true);
  await f.user.click(list().getByRole("link", { name: text.new }));
  act(() => f.emitWorkflowRunChanged({ workflowId: saved.id, run: newer }));
  expect(screen.queryByRole("region", { name: text.latestRun })).toBeNull();
});
it("shows a clear busy error if the workflow starts after the delete dialog opens", async () => {
  const f = await editing();
  await waitFor(() => expect(button(text.form.delete).disabled).toBe(false));
  await f.user.click(button(text.form.delete));
  f.workflows.delete.mockResolvedValueOnce({ ok: false, code: "busy" });
  const dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete }));
  await screen.findByText(text.deleteRunning);
});

async function pausedScreen() {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  const run = pausedWorkflowRun();
  run.steps[0].response =
    "  Full reply\n" + "Long review content. ".repeat(200) + "\nEnd of reply  ";
  await f.workflowStore.writeRun(saved.id, run, saved.createdAt);
  f.open(workflowPath(saved.id));
  await screen.findByRole("button", { name: text.continue });
  return { ...f, saved, run };
}
it("loads a paused run with its full expanded reply and controls, disables Run and Delete, and announces the pause", async () => {
  const f = await pausedScreen();
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  expect(latest.getByText(text.status.paused)).toBeTruthy();
  const reply = latest.getByText(f.run.steps[0].response!, { normalizer: (value) => value });
  expect(reply.textContent).toBe(f.run.steps[0].response);
  expect(reply.closest("details")).toBeNull();
  const completedStep = within(reply.closest("li")!);
  expect(completedStep.getByRole("button", { name: text.continue })).toBeTruthy();
  expect(completedStep.getByRole("button", { name: text.stop })).toBeTruthy();
  expect(screen.getAllByRole("button", { name: text.continue })).toHaveLength(1);
  expect(button(text.run).disabled).toBe(true);
  expect(button(text.form.delete).disabled).toBe(true);
  expect(screen.getByText(text.deletePaused)).toBeTruthy();
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(
    text.pausedAnnouncement(1),
  );
  const history = within(screen.getByRole("region", { name: S.schedules.history.count(1) }));
  expect(history.getByText(text.history.paused)).toBeTruthy();
  expect(list().queryByText(text.history.paused)).toBeNull();
  expect(
    history.queryByText(f.run.steps[0].response!, { normalizer: (value) => value }),
  ).toBeNull();
  expect(
    screen.getAllByText(f.run.steps[0].response!, { normalizer: (value) => value }),
  ).toHaveLength(1);
});
it("renders only the paused step's reply, with no replies in history or a completed latest run", async () => {
  const f = await fixture();
  const saved = await f.workflowStore.create(workflowInput());
  const run = pausedWorkflowRun();
  run.steps[0].response = "Earlier completed reply";
  run.steps[1] = {
    ...run.steps[1],
    status: "done",
    pauseForReview: true,
    sessionId: "second-session",
    response: "Current paused reply",
  };
  const older = workflowRun({
    id: "older",
    startedAt: "2026-12-17T12:00:00.000Z",
    status: "done",
    finishedAt: workflowDate,
    steps: [{ ...run.steps[0], response: "Historical reply" }],
  });
  await f.workflowStore.writeRun(saved.id, older, saved.createdAt);
  await f.workflowStore.writeRun(saved.id, run, saved.createdAt);
  f.open(workflowPath(saved.id));
  await screen.findByRole("button", { name: text.continue });
  expect(screen.queryByText("Earlier completed reply")).toBeNull();
  expect(screen.queryByText("Historical reply")).toBeNull();
  expect(screen.getAllByText("Current paused reply")).toHaveLength(1);
  const history = screen.getByRole("region", { name: S.schedules.history.count(2) });
  expect(within(history).queryByText("Current paused reply")).toBeNull();
  for (const details of history.querySelectorAll("details")) details.open = true;
  expect(
    within(history).getAllByRole("link", { name: S.schedules.history.openSession }),
  ).toHaveLength(3);
  const done = {
    ...run,
    status: "done" as const,
    finishedAt: workflowDate,
    steps: run.steps.map((step) =>
      step.status === "pending"
        ? { ...step, status: "done" as const, sessionId: "last-session", response: "Final reply" }
        : step,
    ),
  };
  act(() => f.emitWorkflowRunChanged({ workflowId: saved.id, run: done }));
  for (const reply of [
    "Earlier completed reply",
    "Current paused reply",
    "Historical reply",
    "Final reply",
  ])
    expect(screen.queryByText(reply)).toBeNull();
});
it.each(["running", "paused"] as const)(
  "keeps an older %s run in the latest card and protects its controls",
  async (status) => {
    const f = await fixture();
    const saved = await f.workflowStore.create(workflowInput());
    const live = { ...pausedWorkflowRun(), status };
    const newer = workflowRun({
      id: "newer",
      startedAt: "2027-01-01T00:00:00.000Z",
      status: "done",
      finishedAt: workflowDate,
      steps: [{ ...live.steps[0], response: "Newer historical reply" }],
    });
    await f.workflowStore.writeRun(saved.id, live, saved.createdAt);
    await f.workflowStore.writeRun(saved.id, newer, saved.createdAt);
    f.open(workflowPath(saved.id));
    const latest = within(await screen.findByRole("region", { name: text.latestRun }));
    expect(latest.getAllByText(text.status.pending)).toHaveLength(2);
    expect(button(text.run).disabled).toBe(true);
    expect(button(text.form.delete).disabled).toBe(true);
    expect(screen.queryByText("Newer historical reply")).toBeNull();
    if (status === "paused") {
      expect(latest.getByRole("button", { name: text.continue })).toBeTruthy();
      expect(
        latest.getByText(live.steps[0].response!, { normalizer: (value) => value }),
      ).toBeTruthy();
      expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(
        text.pausedAnnouncement(1),
      );
    } else expect(latest.queryByRole("button", { name: text.continue })).toBeNull();
  },
);
it("announces a live pause and Continue, disables both controls during the request, and preserves unsaved edits", async () => {
  const f = await editing();
  const run = pausedWorkflowRun();
  await f.workflowStore.writeRun(f.saved.id, run, f.saved.createdAt);
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run }));
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(
    text.pausedAnnouncement(1),
  );
  fireEvent.change(prompt(1), { target: { value: "Changed for the next run" } });
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.continueRun>>>();
  f.workflows.continueRun.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.continue));
  expect(button(text.continue).disabled).toBe(true);
  expect(button(text.stop).disabled).toBe(true);
  await f.user.click(button(text.continue));
  await f.user.click(button(text.stop));
  expect(f.workflows.continueRun).toHaveBeenCalledExactlyOnceWith(f.saved.id, run.id);
  expect(f.workflows.stopRun).not.toHaveBeenCalled();
  const resumed = { ...run, status: "running" as const };
  await f.workflowStore.writeRun(f.saved.id, resumed, f.saved.createdAt);
  await act(async () => {
    f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: resumed });
    pending.resolve({ ok: true, value: { ok: true } });
  });
  await waitFor(() => expect(f.workflows.listRuns).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(
    text.continuedAnnouncement,
  );
  expect(screen.getAllByText(text.continuedAnnouncement)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: text.continue })).toBeNull();
  expect(button(text.stop).disabled).toBe(false);
  expect(prompt(1).value).toBe("Changed for the next run");
  expect(button(text.run).disabled).toBe(true);
});
it("stops a paused run, announces it and shows Stopped (manual) in history", async () => {
  const f = await pausedScreen();
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.stopRun>>>();
  f.workflows.stopRun.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.stop));
  expect(button(text.continue).disabled).toBe(true);
  expect(button(text.stop).disabled).toBe(true);
  const stopped = {
    ...f.run,
    status: "stopped" as const,
    finishedAt: workflowDate,
    steps: f.run.steps.map((step) =>
      step.status === "pending" ? { ...step, status: "cancelled" as const } : step,
    ),
  };
  await f.workflowStore.writeRun(f.saved.id, stopped, f.saved.createdAt);
  await act(async () => {
    f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: stopped });
    pending.resolve({ ok: true, value: { ok: true } });
  });
  expect(f.workflows.stopRun).toHaveBeenCalledExactlyOnceWith(f.saved.id, f.run.id);
  const history = within(screen.getByRole("region", { name: S.schedules.history.count(1) }));
  expect(history.getByText(text.status.stopped)).toBeTruthy();
  const announcement = [text.cancelledSteps(2), text.runAnnouncement(text.status.stopped)].join(
    " ",
  );
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(announcement);
  expect(screen.getAllByText(announcement)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: text.stop })).toBeNull();
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  expect(button(text.form.delete).disabled).toBe(false);
  await f.user.click(button(text.form.delete));
  const dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete }));
  await screen.findByText(text.empty);
});
it("keeps newer progress when the Continue response arrives after run events", async () => {
  const f = await pausedScreen();
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.continueRun>>>();
  f.workflows.continueRun.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.continue));
  const resumed = { ...f.run, status: "running" as const };
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: resumed }));
  expect(screen.getAllByText(text.continuedAnnouncement)).toHaveLength(1);
  const progressing = {
    ...resumed,
    steps: resumed.steps.map((step, index) =>
      index === 1 ? { ...step, status: "running" as const } : step,
    ),
  };
  await f.workflowStore.writeRun(f.saved.id, progressing, f.saved.createdAt);
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: progressing }));
  const progress = text.announcement(2, text.status.running);
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(progress);
  await act(async () => {
    pending.resolve({ ok: true, value: { ok: true } });
  });
  await waitFor(() => expect(f.workflows.listRuns).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(progress);
  expect(screen.queryByText(text.continuedAnnouncement)).toBeNull();
});
it.each(["limit", "notPaused", "notFound", "notRunning"] as const)(
  "shows the %s reason when Continue is refused and keeps the saved pause",
  async (reason) => {
    const f = await pausedScreen();
    f.workflows.continueRun.mockResolvedValueOnce({ ok: true, value: { ok: false, reason } });
    await f.user.click(button(text.continue));
    expect(await screen.findByText(text.runReasons[reason])).toBeTruthy();
    expect(button(text.run).disabled).toBe(true);
    expect(button(text.form.delete).disabled).toBe(true);
    expect(button(text.continue).disabled).toBe(false);
    expect(button(text.stop).disabled).toBe(false);
    expect((await f.workflowStore.listRuns(f.saved.id))[0]).toEqual(f.run);
  },
);
it.each(["continueRun", "stopRun"] as const)(
  "shows storage errors and permits retrying %s",
  async (method) => {
    const f = await pausedScreen();
    f.workflows[method].mockRejectedValueOnce(new Error("private detail"));
    await f.user.click(button(method === "continueRun" ? text.continue : text.stop));
    expect(await screen.findByText(text.reviewError)).toBeTruthy();
    expect(button(text.continue).disabled).toBe(false);
    expect(button(text.stop).disabled).toBe(false);
  },
);
it("shows the paused deletion message if a pause is saved after the delete dialog opens", async () => {
  const f = await editing();
  await f.user.click(button(text.form.delete));
  const dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  await f.workflowStore.writeRun(f.saved.id, pausedWorkflowRun(), f.saved.createdAt);
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete }));
  expect(await within(dialog).findByText(text.deletePaused)).toBeTruthy();
  expect(await f.workflowStore.get(f.saved.id)).toBeTruthy();
});

const conditionSelect = (position: number, label: (step: number) => string) =>
  step(position).getByRole("combobox", { name: label(position) }) as HTMLSelectElement;
const conditionPattern = (position: number) =>
  step(position).getByRole("textbox", {
    name: text.condition.pattern(position),
  }) as HTMLInputElement;
const branchingSteps = () => [
  workflowStep({ id: "one" }),
  workflowStep({ id: "two" }),
  workflowStep({ id: "three" }),
];

it("adds, edits, saves and removes conditions with the requested defaults and later targets", async () => {
  const f = await editing({ steps: branchingSteps() });
  expect(step(1).queryByRole("button", { name: text.condition.add })).toBeNull();
  await f.user.click(step(2).getByRole("button", { name: text.condition.add }));
  expect(document.activeElement).toBe(conditionPattern(2));
  expect(step(2).getByText(text.condition.hint)).toBeTruthy();
  expect(conditionSelect(2, text.condition.mode).value).toBe("text");
  expect(conditionPattern(2).value).toBe("");
  expect(
    step(2)
      .getByRole("checkbox", { name: text.condition.ignoreCase(2) })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(conditionSelect(2, text.condition.onMatch).value).toBe("three");
  expect(
    [...conditionSelect(2, text.condition.onMatch).options].map((option) => option.textContent),
  ).toEqual([text.step(3), text.condition.end]);
  expect(conditionSelect(2, text.condition.onNoMatch).value).toBe("");
  expect(
    [...conditionSelect(2, text.condition.onNoMatch).options].map((option) => option.textContent),
  ).toEqual([text.condition.continue, text.step(3), text.condition.end]);
  await f.user.selectOptions(conditionSelect(2, text.condition.mode), "regex");
  fireEvent.change(conditionPattern(2), { target: { value: "  ^approved$  " } });
  await f.user.click(step(2).getByRole("checkbox", { name: text.condition.ignoreCase(2) }));
  await f.user.selectOptions(conditionSelect(2, text.condition.onNoMatch), "end");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition).toEqual({
    mode: "regex",
    pattern: "^approved$",
    ignoreCase: false,
    onMatch: "three",
    onNoMatch: "end",
  });
  expect(
    step(2).getByText(
      "If the previous step's output matches /^approved$/: go to step 3. Otherwise: end the workflow.",
    ),
  ).toBeTruthy();
  await f.user.selectOptions(conditionSelect(2, text.condition.onMatch), "end");
  await f.user.selectOptions(conditionSelect(2, text.condition.onNoMatch), "three");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition).toMatchObject({
    onMatch: "end",
    onNoMatch: "three",
  });
  await f.user.selectOptions(conditionSelect(2, text.condition.onNoMatch), "");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition).not.toHaveProperty(
    "onNoMatch",
  );
  await f.user.click(step(2).getByRole("button", { name: text.condition.remove }));
  expect(step(2).queryByRole("group", { name: text.condition.title })).toBeNull();
  expect(document.activeElement).toBe(step(2).getByRole("button", { name: text.condition.add }));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1]).not.toHaveProperty("condition");
  await f.user.click(step(3).getByRole("button", { name: text.condition.add }));
  expect(conditionSelect(3, text.condition.onMatch).value).toBe("end");
  expect(conditionSelect(3, text.condition.onNoMatch).value).toBe("");
});
it("shows shared inline errors for empty and invalid regex patterns, focuses the field and blocks save", async () => {
  const f = await editing({ steps: branchingSteps() });
  await f.user.click(step(2).getByRole("button", { name: text.condition.add }));
  expect(step(2).queryByRole("alert")).toBeNull();
  expect(conditionPattern(2).getAttribute("aria-invalid")).toBe("false");
  expect(button(text.form.save).disabled).toBe(false);
  await f.user.click(button(text.form.save));
  expect(button(text.form.save).disabled).toBe(false);
  expect(step(2).getByText(text.condition.errors.pattern(500))).toBeTruthy();
  expect(conditionPattern(2).getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(conditionPattern(2));
  expect(f.workflows.update).not.toHaveBeenCalled();
  await f.user.selectOptions(conditionSelect(2, text.condition.mode), "regex");
  fireEvent.change(conditionPattern(2), { target: { value: "[" } });
  await f.user.click(button(text.form.save));
  expect(step(2).getByText(text.condition.errors.regex)).toBeTruthy();
  expect(f.workflows.update).not.toHaveBeenCalled();
  fireEvent.change(conditionPattern(2), { target: { value: "approved" } });
  expect(step(2).queryByText(text.condition.errors.regex)).toBeNull();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
});
it.each(["onMatch", "onNoMatch"] as const)(
  "retains a removed %s target id, shows the error and saves only after replacement",
  async (key) => {
    const steps = branchingSteps();
    steps[1].condition = workflowCondition({ [key]: "three" });
    const f = await editing({ steps });
    await f.user.click(button(text.removeStepLabel(3)));
    expect(step(2).queryByRole("alert")).toBeNull();
    await f.user.click(button(text.form.save));
    const select = conditionSelect(2, text.condition[key]);
    expect(select.value).toBe("three");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.selectedOptions[0].textContent).toBe(text.condition.errors.target);
    expect(step(2).getByRole("alert").textContent).toBe(text.condition.errors.target);
    expect(f.workflows.update).not.toHaveBeenCalled();
    await f.user.selectOptions(select, "end");
    expect(step(2).queryByRole("alert")).toBeNull();
    await f.user.click(button(text.form.save));
    await screen.findByText(text.saved);
    expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition?.[key]).toBe("end");
  },
);
it.each(["onMatch", "onNoMatch"] as const)(
  "keeps %s target ids through moves, blocks backward routes and clears the error when moved back",
  async (key) => {
    const steps = branchingSteps();
    steps[1].condition = workflowCondition({ [key]: "three" });
    const f = await editing({ steps });
    await f.user.click(button(text.moveStepDown(2)));
    expect(conditionSelect(3, text.condition[key]).value).toBe("three");
    expect(step(3).queryByRole("alert")).toBeNull();
    await f.user.click(button(text.form.save));
    expect(
      step(3).getByText("Step 3 can't route back to step 2. That would make a loop."),
    ).toBeTruthy();
    expect(f.workflows.update).not.toHaveBeenCalled();
    await f.user.click(button(text.moveStepUp(3)));
    expect(step(2).queryByRole("alert")).toBeNull();
    await f.user.click(button(text.form.save));
    await screen.findByText(text.saved);
    expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual(steps);
  },
);
it("retains a condition moved to step 1 and clears its error after moving it down", async () => {
  const steps = branchingSteps();
  steps[1].condition = workflowCondition();
  const f = await editing({ steps });
  await f.user.click(button(text.moveStepUp(2)));
  expect(
    step(1).getByText(
      'If the previous step\'s output contains "approved": end the workflow. Otherwise: run this step.',
    ),
  ).toBeTruthy();
  await f.user.click(button(text.form.save));
  expect(conditionPattern(1).value).toBe("approved");
  expect(step(1).getByText(text.condition.errors.firstStep)).toBeTruthy();
  expect(f.workflows.update).not.toHaveBeenCalled();
  await f.user.click(button(text.moveStepDown(1)));
  expect(screen.queryByText(text.condition.errors.firstStep)).toBeNull();
  expect(conditionPattern(2).value).toBe("approved");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual(steps);
});
it("preserves valid self routes and displays the routing label under the step heading", async () => {
  const steps = branchingSteps();
  steps[1].condition = workflowCondition({ onMatch: "two", onNoMatch: "two" });
  const f = await editing({ steps });
  const label = step(2).getByText(
    'If the previous step\'s output contains "approved": run this step. Otherwise: run this step.',
  );
  expect(group(2).querySelector("legend")?.nextElementSibling).toBe(label);
  expect(conditionSelect(2, text.condition.onMatch).value).toBe("two");
  expect(conditionSelect(2, text.condition.onNoMatch).value).toBe("two");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition).toEqual(steps[1].condition);
});
it("counts condition-only edits as dirty and returns to clean when restored", async () => {
  const steps = branchingSteps();
  steps[1].condition = workflowCondition();
  const f = await editing({ steps });
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  await f.user.click(step(2).getByRole("checkbox", { name: text.condition.ignoreCase(2) }));
  expect(button(text.run).disabled).toBe(true);
  await f.user.click(list().getByRole("link", { name: text.new }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await f.user.click(button(S.builder.stay));
  await f.user.click(step(2).getByRole("checkbox", { name: text.condition.ignoreCase(2) }));
  expect(button(text.run).disabled).toBe(false);
  await f.user.selectOptions(conditionSelect(2, text.condition.onNoMatch), "three");
  expect(button(text.run).disabled).toBe(true);
  await f.user.selectOptions(conditionSelect(2, text.condition.onNoMatch), "");
  expect(button(text.run).disabled).toBe(false);
  await f.user.click(step(2).getByRole("button", { name: text.condition.remove }));
  expect(button(text.run).disabled).toBe(true);
});
it("renders skipped statuses and both route notes in live progress and saved history with snapshot labels", async () => {
  const steps = branchingSteps();
  steps[1].condition = workflowCondition({ pattern: "Edited later" });
  const f = await editing({ steps });
  const run = workflowRun();
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }));
  run.steps[0] = {
    ...run.steps[0],
    status: "done",
    sessionId: "first-session",
    response: "Approved",
  };
  run.steps[1] = {
    ...run.steps[1],
    condition: workflowCondition({ onMatch: "three" }),
    route: "match",
    status: "skipped",
  };
  run.steps[2] = {
    ...run.steps[2],
    condition: workflowCondition({ pattern: "rejected", onMatch: "three", onNoMatch: "end" }),
    route: "noMatch",
    status: "skipped",
  };
  run.status = "done";
  run.finishedAt = workflowDate;
  await f.workflowStore.writeRun(f.saved.id, run, f.saved.createdAt);
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run }));
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  expect(latest.getAllByText(text.status.skipped)).toHaveLength(2);
  expect(latest.getByText(text.condition.matched)).toBeTruthy();
  expect(latest.getByText(text.condition.notMatched)).toBeTruthy();
  const label =
    'If the previous step\'s output contains "approved": go to step 3. Otherwise: run this step.';
  expect(latest.getByText(label)).toBeTruthy();
  expect(
    latest.getByText(
      'If the previous step\'s output contains "rejected": run this step. Otherwise: end the workflow.',
    ),
  ).toBeTruthy();
  expect(screen.getByRole("status", { name: text.progress }).textContent).toBe(
    `${text.announcement(1, text.status.done)} 2 steps skipped. ${text.runAnnouncement(text.status.done)}`,
  );
  const runHistory = screen.getByRole("region", { name: S.schedules.history.count(1) });
  await f.user.click(runHistory.querySelector("summary")!);
  expect(within(runHistory).getAllByText(text.status.skipped)).toHaveLength(2);
  expect(within(runHistory).getByText(text.condition.matched)).toBeTruthy();
  expect(within(runHistory).getByText(text.condition.notMatched)).toBeTruthy();
  expect(within(runHistory).getByText(label)).toBeTruthy();
  cleanup();
  f.open(workflowPath(f.saved.id));
  const reloaded = within(await screen.findByRole("region", { name: text.latestRun }));
  expect(reloaded.getByText(label)).toBeTruthy();
  expect(reloaded.getAllByText(text.status.skipped)).toHaveLength(2);
});

it("numbers all condition field names by their step", async () => {
  const f = await editing({ steps: branchingSteps() });
  await f.user.click(step(2).getByRole("button", { name: text.condition.add }));
  await f.user.click(step(3).getByRole("button", { name: text.condition.add }));
  expect(screen.getByRole("combobox", { name: "Step 3 condition mode" })).toBe(
    conditionSelect(3, text.condition.mode),
  );
  expect(screen.getByRole("textbox", { name: "Step 3 pattern" })).toBe(conditionPattern(3));
  expect(screen.getByRole("checkbox", { name: "Step 3 ignore case" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Step 3: if it matches, go to" })).toBe(
    conditionSelect(3, text.condition.onMatch),
  );
  expect(screen.getByRole("combobox", { name: "Step 3: otherwise, go to" })).toBe(
    conditionSelect(3, text.condition.onNoMatch),
  );
  expect(document.activeElement).toBe(conditionPattern(3));
  await f.user.click(step(3).getByRole("button", { name: text.condition.remove }));
  expect(document.activeElement).toBe(step(3).getByRole("button", { name: text.condition.add }));
});

it("keeps later option numbers when filtering a step named end", async () => {
  const steps = [...branchingSteps(), workflowStep({ id: "four" })];
  steps[2].id = "end";
  steps[1].condition = workflowCondition();
  await editing({ steps });
  for (const key of ["onMatch", "onNoMatch"] as const) {
    const options = [...conditionSelect(2, text.condition[key]).options];
    expect(options.filter((option) => option.value === "end")).toHaveLength(1);
    expect(options.find((option) => option.value === "four")?.textContent).toBe(text.step(4));
  }
});

const parallelToggle = (position: number) =>
  step(position).getByRole("checkbox", { name: text.parallel.toggle(position) });
it.each(["on", "off", "join"])(
  "keeps keyboard focus on the parallel toggle after %s",
  async (change) => {
    const steps = branchingSteps();
    if (change === "off") steps[0].parallel = true;
    if (change === "join") steps[1].parallel = true;
    const f = await editing({ steps });
    parallelToggle(1).focus();
    await f.user.keyboard(" ");
    expect(document.activeElement).toBe(parallelToggle(1));
    expect(parallelToggle(1).getAttribute("aria-checked")).toBe(
      change === "off" ? "false" : "true",
    );
    if (change === "join")
      expect(screen.getByRole("group", { name: text.parallel.label(1, 3) })).toBeTruthy();
  },
);
it("toggles parallel groups, includes flags in dirty state, and saves only enabled flags", async () => {
  const f = await editing({ steps: branchingSteps() });
  await waitFor(() => expect(button(text.run).disabled).toBe(false));
  expect(step(3).queryByRole("checkbox", { name: text.parallel.toggle(3) })).toBeNull();
  await f.user.click(parallelToggle(1));
  const block = screen.getByRole("group", { name: text.parallel.label(1, 2) });
  expect(block.hasAttribute("aria-label")).toBe(false);
  expect(document.getElementById(block.getAttribute("aria-labelledby")!)).toBe(
    within(block).getByText(text.parallel.label(1, 2)),
  );
  expect(document.activeElement).toBe(parallelToggle(1));
  expect(block.className).toContain("border-l-4");
  expect(within(block).getByRole("group", { name: text.step(1) })).toBeTruthy();
  expect(within(block).getByRole("group", { name: text.step(2) })).toBeTruthy();
  expect(button(text.run).disabled).toBe(true);
  expect(disabled(step(1).getByRole("checkbox", { name: text.form.pause(1) }))).toBe(true);
  expect(step(2).queryByRole("button", { name: text.condition.add })).toBeNull();
  await f.user.click(parallelToggle(1));
  expect(button(text.run).disabled).toBe(false);
  expect(document.activeElement).toBe(parallelToggle(1));
  await f.user.click(parallelToggle(1));
  await f.user.click(parallelToggle(2));
  expect(screen.getByRole("group", { name: text.parallel.label(1, 3) })).toBeTruthy();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps.map((step) => step.parallel)).toEqual([
    true,
    true,
    undefined,
  ]);
  expect((await f.workflowStore.get(f.saved.id))?.steps[2]).not.toHaveProperty("parallel");
});
it.each(["pause", "condition", "target"])(
  "disables a join that would invalidate an existing %s and explains why",
  async (kind) => {
    const steps = [...branchingSteps(), workflowStep({ id: "four" })];
    if (kind === "pause") steps[1].pauseForReview = true;
    if (kind === "condition") steps[2].condition = workflowCondition();
    if (kind === "target") steps[1].condition = workflowCondition({ onMatch: "three" });
    await editing({ steps });
    expect(disabled(parallelToggle(2))).toBe(true);
    const hint = step(2).getByText(
      kind === "pause"
        ? text.parallel.errors.pause
        : kind === "condition"
          ? text.parallel.errors.condition
          : text.parallel.errors.target(3, 2),
    );
    expect(document.getElementById(parallelToggle(2).getAttribute("aria-describedby")!)).toBe(hint);
  },
);
it("keeps the parallel flag when moved to last, shows its error, and lets the user turn it off", async () => {
  const steps = [workflowStep({ id: "one", parallel: true }), workflowStep({ id: "two" })];
  const f = await editing({ steps });
  await f.user.click(button(text.moveStepDown(1)));
  expect(parallelToggle(2).getAttribute("aria-checked")).toBe("true");
  expect(step(2).getByRole("alert").textContent).toBe(text.parallel.errors.last);
  expect(document.getElementById(parallelToggle(2).getAttribute("aria-describedby")!)).toBe(
    step(2).getByRole("alert"),
  );
  await f.user.click(button(text.form.save));
  expect(f.workflows.update).not.toHaveBeenCalled();
  await f.user.click(parallelToggle(2));
  expect(step(2).queryByText(text.parallel.errors.last)).toBeNull();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps.map((step) => step.id)).toEqual([
    "two",
    "one",
  ]);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1]).not.toHaveProperty("parallel");
});
it("recomputes groups after removal and retains a trailing flag until corrected", async () => {
  const f = await editing({
    steps: [
      workflowStep({ parallel: true }),
      workflowStep({ id: "two", parallel: true }),
      workflowStep({ id: "three" }),
    ],
  });
  await f.user.click(button(text.removeStepLabel(2)));
  expect(screen.getByRole("group", { name: text.parallel.label(1, 2) })).toBeTruthy();
  await f.user.click(button(text.removeStepLabel(2)));
  expect(step(1).getByText(text.parallel.errors.last)).toBeTruthy();
  expect(parallelToggle(1).getAttribute("aria-checked")).toBe("true");
  await f.user.click(button(text.addStep));
  expect(screen.queryByText(text.parallel.errors.last)).toBeNull();
  expect(screen.getByRole("group", { name: text.parallel.label(1, 2) })).toBeTruthy();
});
it("prevents joining five steps and validates an oversized group created by moving a flagged step", async () => {
  const steps = Array.from({ length: 6 }, (_, index) =>
    workflowStep({
      id: `step-${index}`,
      ...([0, 1, 2, 4].includes(index) ? { parallel: true } : {}),
    }),
  );
  const f = await editing({ steps });
  expect(disabled(parallelToggle(4))).toBe(true);
  expect(step(4).getByText(text.parallel.errors.size)).toBeTruthy();
  await f.user.click(button(text.moveStepUp(5)));
  expect(screen.getByRole("group", { name: text.parallel.label(1, 5) })).toBeTruthy();
  expect(step(1).getByRole("alert").textContent).toBe(text.parallel.errors.size);
  await f.user.click(button(text.form.save));
  expect(f.workflows.update).not.toHaveBeenCalled();
  await f.user.click(button(text.moveStepDown(4)));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
});
it("retains a condition moved inside a group and lets the user remove it", async () => {
  const steps = [...branchingSteps(), workflowStep({ id: "four" })];
  steps[1].condition = workflowCondition();
  steps[2].parallel = true;
  const f = await editing({ steps });
  await f.user.click(button(text.moveStepUp(3)));
  expect(conditionPattern(3).value).toBe("approved");
  expect(step(3).getByText(text.parallel.errors.condition)).toBeTruthy();
  await f.user.click(button(text.form.save));
  expect(f.workflows.update).not.toHaveBeenCalled();
  await f.user.click(step(3).getByRole("button", { name: text.condition.remove }));
  expect(step(3).queryByRole("button", { name: text.condition.add })).toBeNull();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
});
it.each(["onMatch", "onNoMatch"] as const)(
  "retains a %s target moved into a group and offers group starts for repair",
  async (key) => {
    const steps = [
      ...branchingSteps(),
      workflowStep({ id: "four" }),
      workflowStep({ id: "five", parallel: true }),
      workflowStep({ id: "six" }),
    ];
    steps[1].condition = workflowCondition({ [key]: "four" });
    const f = await editing({ steps });
    await f.user.click(button(text.moveStepUp(5)));
    await f.user.click(button(text.form.save));
    const select = conditionSelect(2, text.condition[key]);
    expect(select.value).toBe("four");
    expect(select.selectedOptions[0].disabled).toBe(true);
    expect(step(2).getByRole("alert").textContent).toBe(text.parallel.errors.target(5, 4));
    expect(f.workflows.update).not.toHaveBeenCalled();
    await f.user.selectOptions(select, "five");
    await f.user.click(button(text.form.save));
    await screen.findByText(text.saved);
    expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition?.[key]).toBe("five");
  },
);
it("shows parallel blocks, multiple Running members, their sessions and cancellation reasons in detail and history", async () => {
  const f = await editing({
    steps: [
      workflowStep({ parallel: true }),
      workflowStep({ id: "two" }),
      workflowStep({ id: "three" }),
    ],
  });
  const run = workflowRun();
  run.steps[0].parallel = true;
  for (const [index, step] of run.steps.slice(0, 2).entries()) {
    step.status = "running";
    step.sessionId = `session-${index}`;
  }
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run: structuredClone(run) }));
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  const block = within(latest.getByRole("group", { name: text.parallel.label(1, 2) }));
  expect(block.getAllByText(text.status.running)).toHaveLength(2);
  expect(
    block
      .getAllByRole("link", { name: S.schedules.history.openSession })
      .map((link) => link.getAttribute("href")),
  ).toEqual(["#/sessions/session-0", "#/sessions/session-1"]);
  Object.assign(run.steps[0], { status: "cancelled", error: text.runErrors.parallelCancelled(2) });
  Object.assign(run.steps[1], { status: "failed", error: S.schedules.reasons.failed });
  run.steps[2].status = "cancelled";
  run.status = "failed";
  run.finishedAt = workflowDate;
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run }));
  expect(block.getByText(text.runErrors.parallelCancelled(2))).toBeTruthy();
  expect(block.queryByText(text.status.running)).toBeNull();
  const history = screen.getByRole("region", { name: S.schedules.history.count(1) });
  await f.user.click(history.querySelector("summary")!);
  expect(within(history).getByRole("group", { name: text.parallel.label(1, 2) })).toBeTruthy();
  expect(within(history).getByText(text.runErrors.parallelCancelled(2))).toBeTruthy();
});
it("shows every skipped group member and the first member's routing label", async () => {
  const f = await editing();
  const run = workflowRun({ status: "done", finishedAt: workflowDate });
  Object.assign(run.steps[0], { status: "done", sessionId: "first", response: "Approved" });
  Object.assign(run.steps[1], {
    parallel: true,
    condition: workflowCondition(),
    route: "match",
    status: "skipped",
  });
  run.steps[2].status = "skipped";
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run }));
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  const block = within(latest.getByRole("group", { name: text.parallel.label(2, 3) }));
  expect(block.getAllByText(text.status.skipped)).toHaveLength(2);
  expect(block.getByText(text.condition.matched)).toBeTruthy();
  expect(
    block.getByText(
      text.condition.label("approved", false, text.condition.routeEnd, text.condition.routeThis),
    ),
  ).toBeTruthy();
});
it("reviews the whole group's saved output after a pause", async () => {
  const f = await editing();
  const run = pausedWorkflowRun();
  run.steps[0].parallel = true;
  delete run.steps[0].pauseForReview;
  run.steps[0].response = "First";
  Object.assign(run.steps[1], {
    status: "done",
    pauseForReview: true,
    sessionId: "second",
    response: "Second",
  });
  act(() => f.emitWorkflowRunChanged({ workflowId: f.saved.id, run }));
  const latest = within(screen.getByRole("region", { name: text.latestRun }));
  expect(
    latest.getByText("Step 1 output:\nFirst\n\nStep 2 output:\nSecond", {
      normalizer: (value) => value,
    }),
  ).toBeTruthy();
  expect(latest.getAllByRole("button", { name: text.continue })).toHaveLength(1);
});
it("lets a group condition run this group and excludes its inner members from both route menus", async () => {
  const steps = [...branchingSteps(), workflowStep({ id: "four" })];
  steps[1].parallel = true;
  const f = await editing({ steps });
  await f.user.click(step(2).getByRole("button", { name: text.condition.add }));
  for (const key of ["onMatch", "onNoMatch"] as const) {
    const select = conditionSelect(2, text.condition[key]);
    expect([...select.options].some((option) => option.value === "three")).toBe(false);
    expect([...select.options].some((option) => option.value === "two")).toBe(true);
  }
  fireEvent.change(conditionPattern(2), { target: { value: "approved" } });
  await f.user.selectOptions(conditionSelect(2, text.condition.onMatch), "two");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[1].condition?.onMatch).toBe("two");
});
