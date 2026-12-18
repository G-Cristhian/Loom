// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { S } from "../src/strings.js";
import { MAX_WORKFLOW_NAME, MAX_WORKFLOW_PROMPT, MAX_WORKFLOW_STEPS, type WorkflowInput } from "../src/workflows/workflow.js";
import { NEW_WORKFLOW_ROUTE, parseWorkflowRoute, workflowPath } from "../ui/src/lib/hash-router";
import { button, installFakeBridge, textbox } from "./fake-bridge.js";
import { deferred, draft, savedAgent } from "./agent-fixtures.js";
import { workflowInput, workflowStep } from "./workflow-fixtures.js";

const text = S.workflows;
afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "#/"); vi.restoreAllMocks(); });
async function fixture() {
  const f = await installFakeBridge([savedAgent()], [{ name: "App", type: "code" }]);
  const open = (route = "#/workflows") => { history.replaceState(null, "", route); return render(createElement(App)); };
  return { ...f, open, user: userEvent.setup() };
}
async function editing(input: Partial<WorkflowInput> = {}) {
  const f = await fixture(); const saved = await f.workflowStore.create(workflowInput(input)); f.open(workflowPath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
  return { ...f, saved };
}
const group = (position: number) => screen.getByRole("group", { name: text.step(position) });
const step = (position: number) => within(group(position));
const prompt = (position: number) => screen.getByRole("textbox", { name: text.form.prompt(position) }) as HTMLTextAreaElement;
const list = () => within(screen.getByRole("complementary", { name: text.title }));
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;

it("uses schedule-shaped routes with distinct prefixes", () => {
  expect(parseWorkflowRoute("#/workflows")).toEqual({ id: "", editing: false });
  expect(parseWorkflowRoute(NEW_WORKFLOW_ROUTE)).toEqual({ id: "new", editing: false });
  expect(parseWorkflowRoute(workflowPath("review"))).toEqual({ id: "review", editing: false });
  expect(parseWorkflowRoute("#/workflows-other")).toBeNull(); expect(parseWorkflowRoute("#/schedules")).toBeNull();
});
it("shows the empty state and opens a new workflow with one blank step and pause off", async () => {
  const f = await fixture(); f.open();
  await screen.findByText(text.empty); expect(screen.getByText(text.emptyHint)).toBeTruthy();
  await f.user.click(list().getByRole("link", { name: text.new }));
  expect(await screen.findByRole("textbox", { name: text.form.name })).toBeTruthy();
  expect(location.hash).toBe(NEW_WORKFLOW_ROUTE); expect(prompt(1).value).toBe("");
  expect(screen.getByRole("checkbox", { name: text.form.pause(1) }).getAttribute("aria-checked")).toBe("false");
  for (const label of [text.removeStepLabel(1), text.moveStepUp(1), text.moveStepDown(1)]) expect(disabled(step(1).getByRole("button", { name: label }))).toBe(true);
  expect(screen.getByText(text.firstOutputHint)).toBeTruthy(); expect(screen.queryByText(text.outputHint)).toBeNull();
  expect(screen.getByText(text.pauseHint)).toBeTruthy();
  expect(screen.queryByRole("button", { name: S.schedules.controls.runNow })).toBeNull();
});
it("creates two steps with independent pickers, exact prompts and pause settings, then edits and clears the project", async () => {
  const f = await fixture(); f.open(NEW_WORKFLOW_ROUTE); await screen.findByRole("option", { name: "Ada" });
  await f.user.type(textbox(text.form.name), "Two steps");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(1) }), "ada");
  fireEvent.change(prompt(1), { target: { value: "  Start {{output}}  " } });
  await f.user.click(button(text.addStep));
  expect(document.activeElement).toBe(group(2));
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(2) }), "ada");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(2) }), "app");
  fireEvent.change(prompt(2), { target: { value: "Continue {{output}} and {{Output}}" } });
  await f.user.click(screen.getByRole("checkbox", { name: text.form.pause(2) }));
  expect(step(1).getByText(text.firstOutputHint)).toBeTruthy(); expect(step(2).getByText(text.outputHint)).toBeTruthy();
  await f.user.click(button(text.form.save)); await waitFor(() => expect(location.hash).toBe(workflowPath("two-steps")));
  const saved = (await f.workflowStore.list())[0];
  expect(saved.steps).toEqual([
    { id: expect.any(String), agentId: "ada", prompt: "  Start {{output}}  ", pauseForReview: false },
    { id: expect.any(String), agentId: "ada", projectId: "app", prompt: "Continue {{output}} and {{Output}}", pauseForReview: true },
  ]);
  expect(new Set(saved.steps.map((step) => step.id)).size).toBe(2);
  expect(list().getByText(/2 steps/)).toBeTruthy(); expect(list().getByText(text.updated(saved.updatedAt))).toBeTruthy();
  expect(list().getByRole("link", { name: saved.name }).getAttribute("aria-current")).toBe("page");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(2) }), "");
  await f.user.click(screen.getByRole("checkbox", { name: text.form.pause(2) }));
  fireEvent.change(textbox(text.form.name), { target: { value: "Renamed" } });
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  const updated = await f.workflowStore.get(saved.id);
  expect(updated?.name).toBe("Renamed"); expect(updated?.steps[1]).toEqual({ ...saved.steps[1], projectId: undefined, pauseForReview: false });
  expect(updated?.steps[1]).not.toHaveProperty("projectId");
  expect(f.workflows.create).toHaveBeenCalledTimes(1); expect(f.workflows.update).toHaveBeenCalledTimes(1);
});
it("moves steps with the keyboard, follows focus and announces positions while preserving ids and settings", async () => {
  const steps = [workflowStep({ prompt: "First" }), workflowStep({ id: "second", prompt: "Second", projectId: "app", pauseForReview: true }), workflowStep({ id: "third", prompt: "Third" })];
  const f = await editing({ steps });
  screen.getByRole("button", { name: text.moveStepUp(2) }).focus(); await f.user.keyboard("{Enter}");
  expect([prompt(1).value, prompt(2).value, prompt(3).value]).toEqual(["Second", "First", "Third"]);
  expect(document.activeElement).toBe(group(1));
  expect(screen.getByRole("status").textContent).toBe(text.moved(2, 1));
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  expect(disabled(screen.getByRole("button", { name: text.moveStepUp(1) }))).toBe(true);
  expect(step(1).getByText(text.firstOutputHint)).toBeTruthy();
  screen.getByRole("button", { name: text.moveStepDown(1) }).focus(); await f.user.keyboard(" ");
  expect(document.activeElement).toBe(button(text.moveStepDown(2))); expect(screen.getByRole("status").textContent).toBe(text.moved(1, 2));
  await f.user.click(screen.getByRole("button", { name: text.moveStepDown(2) }));
  expect(document.activeElement).toBe(group(3)); expect(screen.getByRole("status").textContent).toBe(text.moved(2, 3));
  expect(disabled(screen.getByRole("button", { name: text.moveStepDown(3) }))).toBe(true);
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual([steps[0], steps[2], steps[1]]);
});
it("limits adding to twenty steps, allows removing, and keeps one step", async () => {
  const f = await editing({ steps: Array.from({ length: 19 }, (_, i) => workflowStep({ id: `step-${i}` })) });
  await f.user.click(button(text.addStep)); expect(button(text.addStep).disabled).toBe(true);
  expect(screen.getByText(text.stepLimit(MAX_WORKFLOW_STEPS))).toBeTruthy();
  await f.user.click(screen.getByRole("button", { name: text.removeStepLabel(20) }));
  expect(document.activeElement).toBe(group(19)); expect(button(text.addStep).disabled).toBe(false);
  expect(screen.queryByText(text.stepLimit(MAX_WORKFLOW_STEPS))).toBeNull();
});
it("replaces the live announcement content for two identical moves", async () => {
  const f = await editing({ steps: [workflowStep(), workflowStep({ id: "second" })] });
  const status = screen.getByRole("status");
  const emptyAnnouncement = status.firstElementChild;
  await f.user.click(button(text.moveStepUp(2)));
  const firstAnnouncement = status.firstElementChild;
  expect(firstAnnouncement).not.toBe(emptyAnnouncement);
  expect(firstAnnouncement?.textContent).toBe(text.moved(2, 1));
  await f.user.click(button(text.moveStepUp(2)));
  expect(screen.getByRole("status")).toBe(status);
  expect(status.firstElementChild).not.toBe(firstAnnouncement);
  expect(firstAnnouncement?.isConnected).toBe(false);
  expect(status.textContent).toBe(text.moved(2, 1));
});
it("keeps focus on Move up in the moved step until it reaches the first position", async () => {
  const f = await editing({ steps: [workflowStep(), workflowStep({ id: "second" }), workflowStep({ id: "third", prompt: "Third" })] });
  const moveUp = button(text.moveStepUp(3));
  moveUp.focus(); await f.user.keyboard("{Enter}");
  expect(prompt(2).value).toBe("Third");
  expect(document.activeElement).toBe(moveUp);
  expect(moveUp).toBe(button(text.moveStepUp(2)));
  expect(moveUp.disabled).toBe(false);
  await f.user.keyboard("{Enter}");
  expect(prompt(1).value).toBe("Third");
  expect(moveUp.disabled).toBe(true);
  expect(document.activeElement).toBe(group(1));
});
it.each(["app", undefined])("leaves without a guard after restoring the original project %j", async (projectId) => {
  const f = await editing({ steps: [workflowStep({ projectId })] });
  const project = screen.getByRole("combobox", { name: text.form.project(1) });
  await f.user.selectOptions(project, projectId ? "" : "app");
  await f.user.selectOptions(project, projectId ?? "");
  await f.user.click(list().getByRole("link", { name: text.new }));
  await screen.findByRole("heading", { name: text.new });
  expect(location.hash).toBe(NEW_WORKFLOW_ROUTE);
  expect(screen.queryByRole("dialog", { name: S.builder.leaveTitle })).toBeNull();
  expect(f.workflows.update).not.toHaveBeenCalled();
});
it("removes a step and persists the remaining step with its stable id", async () => {
  const steps = [workflowStep(), workflowStep({ id: "second", prompt: "Keep" })];
  const f = await editing({ steps }); await f.user.click(screen.getByRole("button", { name: text.removeStepLabel(1) }));
  expect(prompt(1).value).toBe("Keep"); expect(document.activeElement).toBe(group(1));
  expect(disabled(screen.getByRole("button", { name: text.removeStepLabel(1) }))).toBe(true);
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps).toEqual([steps[1]]);
});
it("loads deleted references with warnings and allows other edits until the user replaces them", async () => {
  const f = await fixture(); const saved = await f.workflowStore.create(workflowInput({ steps: [workflowStep({ projectId: "app" })] }));
  await f.store.delete("ada"); await f.projectStore.delete("app");
  await f.store.save(draft("Grace"));
  f.open(workflowPath(saved.id)); await screen.findByText(text.agentDeleted); await screen.findByText(text.projectDeleted);
  expect(prompt(1).value).toBe(saved.steps[0].prompt);
  expect(step(1).getByRole("option", { name: text.missingAgent("ada") })).toBeTruthy();
  fireEvent.change(textbox(text.form.name), { target: { value: "Other edits" } });
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  expect((await f.workflowStore.get(saved.id))?.steps).toEqual(saved.steps);
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.agent(1) }), "grace");
  await f.user.selectOptions(screen.getByRole("combobox", { name: text.form.project(1) }), "");
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  expect((await f.workflowStore.get(saved.id))?.steps).toEqual([workflowStep({ agentId: "grace" })]);
  expect(screen.queryByText(text.agentDeleted)).toBeNull(); expect(screen.queryByText(text.projectDeleted)).toBeNull();
});
it("shows inline required errors and focuses the first invalid field", async () => {
  const f = await fixture(); f.open(NEW_WORKFLOW_ROUTE); await screen.findByRole("option", { name: "Ada" });
  await f.user.click(button(text.form.save));
  expect(screen.getByText(text.nameError(MAX_WORKFLOW_NAME))).toBeTruthy();
  expect(screen.getByText(text.promptError(MAX_WORKFLOW_PROMPT))).toBeTruthy();
  expect(textbox(text.form.name).getAttribute("aria-invalid")).toBe("true"); expect(document.activeElement).toBe(textbox(text.form.name));
  expect(screen.getByRole("combobox", { name: text.form.agent(1) }).getAttribute("aria-invalid")).toBe("true");
  expect(f.workflows.create).not.toHaveBeenCalled();
});
it.each(["name", "prompt"] as const)("shows overlong and whitespace-only %s errors without saving", async (field) => {
  const f = await editing(); const target = field === "name" ? textbox(text.form.name) : prompt(1);
  const max = field === "name" ? MAX_WORKFLOW_NAME : MAX_WORKFLOW_PROMPT;
  expect(target.maxLength).toBe(max);
  for (const value of ["x".repeat(max + 1), "   "]) {
    fireEvent.change(target, { target: { value } }); await f.user.click(button(text.form.save));
    expect(target.getAttribute("aria-invalid")).toBe("true");
  }
  expect(f.workflows.update).not.toHaveBeenCalled();
});
it("guards leaving via navigation and workflow links, supports staying and discarding, and clears dirty after save", async () => {
  const f = await editing(); fireEvent.change(prompt(1), { target: { value: "Changed" } });
  await f.user.click(screen.getByRole("link", { name: S.nav.agents }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle }); await f.user.click(button(S.builder.stay));
  expect(location.hash).toBe(workflowPath(f.saved.id)); expect(prompt(1).value).toBe("Changed");
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  await f.user.click(list().getByRole("link", { name: text.new })); await screen.findByRole("heading", { name: text.new });
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.click(button(text.addStep)); await f.user.click(list().getByRole("link", { name: f.saved.name }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle }); await f.user.click(button(S.builder.discard));
  await waitFor(() => expect(prompt(1).value).toBe("Changed")); expect(screen.queryByRole("group", { name: text.step(2) })).toBeNull();
});
it("confirms deletion through App, supports cancel, reports errors and retries to the workflows list", async () => {
  const f = await editing(); await f.user.click(button(text.form.delete));
  let dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  expect(within(dialog).getByText(f.saved.name)).toBeTruthy();
  await f.user.click(within(dialog).getByRole("button", { name: S.builder.cancel })); expect(f.workflows.delete).not.toHaveBeenCalled();
  fireEvent.change(prompt(1), { target: { value: "Unsaved" } }); await f.user.click(button(text.form.delete));
  dialog = await screen.findByRole("dialog", { name: text.deleteTitle });
  f.workflows.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete })); await screen.findByText(text.deleteError);
  expect(await f.workflowStore.get(f.saved.id)).toBeTruthy();
  await f.user.click(within(dialog).getByRole("button", { name: text.form.delete })); await screen.findByText(text.empty);
  expect(location.hash).toBe("#/workflows"); expect(await f.workflowStore.list()).toEqual([]); expect(screen.queryByRole("dialog")).toBeNull();
});
it("shows loading, retries a list error, and shows not found only after loading succeeds", async () => {
  const f = await fixture(); const pending = deferred<Awaited<ReturnType<typeof f.workflows.list>>>();
  f.workflows.list.mockReturnValueOnce(pending.promise); f.open(workflowPath("missing"));
  expect(screen.getByText(text.loading)).toBeTruthy(); expect(screen.queryByText(text.notFound)).toBeNull();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(screen.getByText(text.loadError)).toBeTruthy(); expect(screen.queryByText(text.notFound)).toBeNull();
  await f.user.click(button(S.common.retry)); expect(await screen.findByText(text.notFound)).toBeTruthy();
  expect(f.workflows.list).toHaveBeenCalledTimes(2);
});
it("lists a saved workflow without selecting it and opens it for editing", async () => {
  const f = await fixture(); const saved = await f.workflowStore.create(workflowInput()); f.open();
  await screen.findByText(text.select); expect(list().getByText(/1 step/)).toBeTruthy();
  await f.user.click(list().getByRole("link", { name: saved.name })); await screen.findByRole("heading", { name: text.edit });
  expect(prompt(1).value).toBe(saved.steps[0].prompt);
});
it.each(["agents", "projects"] as const)("retries %s load errors without treating unknown references as deleted", async (kind) => {
  const f = await fixture(); const saved = await f.workflowStore.create(workflowInput({ steps: [workflowStep({ projectId: "app" })] }));
  const load = kind === "agents" ? f.list : f.projects.list;
  load.mockResolvedValueOnce({ ok: false, code: "storage" }); f.open(workflowPath(saved.id));
  await screen.findByText(text.resourcesError); expect(button(text.form.save).disabled).toBe(true);
  expect(screen.queryByText(kind === "agents" ? text.agentDeleted : text.projectDeleted)).toBeNull();
  await f.user.click(button(S.common.retry)); await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
  expect(screen.queryByText(text.resourcesError)).toBeNull(); expect(load).toHaveBeenCalledTimes(2);
});
it("preserves the draft on failed saves and prevents duplicate saves while one is pending", async () => {
  const f = await editing(); fireEvent.change(prompt(1), { target: { value: "Changed" } });
  const pending = deferred<Awaited<ReturnType<typeof f.workflows.update>>>(); f.workflows.update.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.form.save)); expect(button(text.form.save).disabled).toBe(true);
  await f.user.click(button(text.form.save)); expect(f.workflows.update).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ ok: false, code: "storage" })); await screen.findByText(text.saveError);
  expect(prompt(1).value).toBe("Changed");
  f.workflows.update.mockResolvedValueOnce({ ok: false, code: "invalid" });
  await f.user.click(button(text.form.save)); await screen.findByText(text.invalidError);
  await f.user.click(button(text.form.save)); await screen.findByText(text.saved);
  expect((await f.workflowStore.get(f.saved.id))?.steps[0].prompt).toBe("Changed");
});
