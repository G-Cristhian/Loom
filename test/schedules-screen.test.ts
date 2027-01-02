// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  isInaccessible,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import cronstrue from "cronstrue";
import { App } from "../ui/src/App";
import { screenCopy } from "../ui/src/screen-copy";
import { S } from "../src/strings.js";
import { NEW_SCHEDULE_ROUTE, parseScheduleRoute, schedulePath } from "../ui/src/lib/hash-router";
import { relativeRunTime } from "../ui/src/schedules/run-history";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { scheduleView, type ScheduleInput } from "../src/schedules/schedule.js";

const text = S.schedules;
afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.restoreAllMocks();
});
async function fixture() {
  const f = await installFakeBridge([savedAgent()], [{ name: "App", type: "code" }]);
  const open = (route = "#/schedules") => {
    history.replaceState(null, "", route);
    return render(createElement(App));
  };
  return { ...f, open, user: userEvent.setup() };
}
async function editing(input: Partial<ScheduleInput> = {}) {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput(input));
  f.open(schedulePath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  await waitFor(() => expect(select(text.form.agent).disabled).toBe(false));
  return { ...f, saved };
}
const active = (name: string = text.form.enabled) =>
  screen.getByRole("switch", { name }) as HTMLInputElement;
const list = () => within(screen.getByRole("complementary", { name: text.title }));
const historyPanel = () =>
  screen.getByRole("region", {
    name: (name) => name === text.history.title || name.startsWith(`${text.history.title} (`),
  });

it("parses schedule routes like the other item routes and distinguishes prefixes", () => {
  expect(parseScheduleRoute("#/schedules")).toEqual({ id: "", editing: false });
  expect(parseScheduleRoute(NEW_SCHEDULE_ROUTE)).toEqual({ id: "new", editing: false });
  expect(parseScheduleRoute(schedulePath("daily-review"))).toEqual({
    id: "daily-review",
    editing: false,
  });
  expect(parseScheduleRoute("#/schedules-other")).toBeNull();
  expect(parseScheduleRoute("#/sessions")).toBeNull();
});
it("renders the empty screen and create links with an active nav item", async () => {
  const f = await fixture();
  f.open();
  expect(await screen.findByRole("heading", { name: text.empty })).toBeTruthy();
  expect(screen.getByText(text.emptyHint)).toBeTruthy();
  expect(screen.getAllByRole("link", { name: text.new })).toHaveLength(2);
  expect(screen.getByRole("link", { name: S.nav.schedules }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByText(text.empty).parentElement?.querySelector("svg")).toBeTruthy();
  expect(f.schedules.listRuns).not.toHaveBeenCalled();
});
it.each(["#/schedules", "#/schedules/unknown", "#/schedules/a/b"])(
  "shows the selection hint for %s",
  async (route) => {
    const f = await fixture();
    await f.scheduleStore.create(scheduleInput());
    f.open(route);
    expect(
      await screen.findByText(route === "#/schedules" ? screenCopy.allSchedules : text.select),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull();
    expect(await list().findByText("Ada · Every day")).toBeTruthy();
  },
);
it("retries schedule loading after a safe error", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.list>>>();
  f.schedules.list.mockReturnValueOnce(pending.promise);
  f.open();
  expect(screen.getByText(text.loading)).toBeTruthy();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(text.loadError)).toBeTruthy();
  await f.user.click(button(S.common.retry));
  expect(await screen.findByText(text.empty)).toBeTruthy();
  expect(f.schedules.list).toHaveBeenCalledTimes(2);
});
it("creates a schedule using agent/project pickers and navigates to its selected form without running anything", async () => {
  const f = await fixture();
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  expect(button(text.form.save).disabled).toBe(true);
  expect(active().checked).toBe(true);
  expect(select(text.form.project).value).toBe("");
  await f.user.type(textbox(text.form.name), "Morning review");
  await f.user.selectOptions(select(text.form.agent), "ada");
  await f.user.selectOptions(select(text.form.project), "app");
  await f.user.type(textbox(text.form.task), "Check the build.");
  await f.user.click(button(text.form.save));
  await waitFor(() => expect(location.hash).toBe("#/schedules/morning-review"));
  expect(f.schedules.create).toHaveBeenCalledExactlyOnceWith({
    name: "Morning review",
    agentId: "ada",
    projectId: "app",
    prompt: "Check the build.",
    enabled: true,
    trigger: { kind: "interval", every: 1, unit: "hours" },
  });
  expect(
    list()
      .getByRole("link", { name: "Morning review" })
      .closest(".schedule-row")
      ?.getAttribute("aria-current"),
  ).toBe("page");
  expect(await f.scheduleStore.listRuns("morning-review")).toEqual([]);
  expect(f.sessionSpawn.start).not.toHaveBeenCalled();
  expect(f.sessions.send).not.toHaveBeenCalled();
});
it("selects a saved schedule, edits it, saves in place and keeps its id and creation date", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.open();
  await f.user.click(await list().findByRole("link", { name: saved.name }));
  await screen.findByRole("textbox", { name: text.form.name });
  await f.user.clear(textbox(text.form.name));
  await f.user.type(textbox(text.form.name), "Renamed");
  await f.user.clear(textbox(text.form.task));
  await f.user.type(textbox(text.form.task), "Changed task");
  await f.user.click(active());
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(await f.scheduleStore.list()).toEqual([
    {
      ...saved,
      name: "Renamed",
      prompt: "Changed task",
      enabled: false,
      updatedAt: expect.any(String),
    },
  ]);
  expect(location.hash).toBe(schedulePath(saved.id));
  expect(active(text.toggleLabel("Renamed")).checked).toBe(false);
});
it("keeps edits on save failure and retries without duplicating submissions", async () => {
  const f = await editing();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.update>>>();
  f.schedules.update.mockReturnValueOnce(pending.promise);
  await f.user.type(textbox(text.form.task), " More detail");
  await f.user.click(button(text.form.save));
  expect(button(text.form.save).disabled).toBe(true);
  expect(active(text.toggleLabel(f.saved.name)).disabled).toBe(true);
  await f.user.click(button(text.form.save));
  expect(f.schedules.update).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(text.saveError)).toBeTruthy();
  expect(textbox(text.form.task).value).toBe("Review the changes. More detail");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update).toHaveBeenCalledTimes(2);
});
it("saves a list toggle immediately, disables it while pending and preserves unsaved form edits", async () => {
  const f = await editing();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.setEnabled>>>();
  f.schedules.setEnabled.mockReturnValueOnce(pending.promise);
  await f.user.type(textbox(text.form.name), " draft");
  await f.user.type(textbox(text.form.task), " draft");
  const rowSwitch = active(text.toggleLabel(f.saved.name));
  expect(rowSwitch.closest("button")).toBeNull();
  expect(rowSwitch.closest("a")).toBeNull();
  await f.user.click(rowSwitch);
  expect(rowSwitch.checked).toBe(false);
  expect(rowSwitch.disabled).toBe(true);
  expect(button(text.form.save).disabled).toBe(true);
  expect(f.schedules.setEnabled).toHaveBeenCalledExactlyOnceWith(f.saved.id, false);
  expect(f.schedules.update).not.toHaveBeenCalled();
  const toggled = await f.scheduleStore.setEnabled(f.saved.id, false);
  await act(async () => pending.resolve({ ok: true, value: scheduleView(toggled) }));
  await waitFor(() => expect(rowSwitch.disabled).toBe(false));
  expect(textbox(text.form.name).value).toBe(f.saved.name + " draft");
  expect(textbox(text.form.task).value).toBe(f.saved.prompt + " draft");
  expect(active().checked).toBe(false);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0]).toMatchObject({
    name: f.saved.name + " draft",
    prompt: f.saved.prompt + " draft",
    enabled: false,
  });
});
it("reverts a failed toggle, shows an error and supports keyboard toggling without selecting the row", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.open();
  const rowSwitch = (await screen.findByRole("switch", {
    name: text.toggleLabel(saved.name),
  })) as HTMLInputElement;
  f.schedules.setEnabled.mockResolvedValueOnce({ ok: false, code: "storage" });
  rowSwitch.focus();
  await f.user.keyboard(" ");
  expect(await screen.findByText(text.toggleError)).toBeTruthy();
  expect(rowSwitch.checked).toBe(true);
  expect(location.hash).toBe("#/schedules");
  expect(rowSwitch.disabled).toBe(false);
  await f.user.keyboard(" ");
  await waitFor(() => expect(rowSwitch.disabled).toBe(false));
  expect(rowSwitch.checked).toBe(false);
  expect(screen.queryByText(text.toggleError)).toBeNull();
});
it("shows a deleted agent in the row and form, and requires an existing selection to save", async () => {
  const f = await editing({ agentId: "deleted-agent" });
  expect(screen.getByText(text.agentDeleted)).toBeTruthy();
  expect(list().getByText("Agent deleted · Every day")).toBeTruthy();
  expect(select(text.form.agent).value).toBe("");
  expect(button(text.form.save).disabled).toBe(true);
  expect((await f.scheduleStore.list())[0].agentId).toBe("deleted-agent");
  await f.user.selectOptions(select(text.form.agent), "ada");
  expect(button(text.form.save).disabled).toBe(false);
});
it.each(["", "app"])("requires a deleted project to be cleared or replaced: %s", async (id) => {
  const f = await editing({ projectId: "deleted-project" });
  expect(screen.getByText(text.projectDeleted)).toBeTruthy();
  expect(button(text.form.save).disabled).toBe(true);
  expect(select(text.form.project).selectedOptions[0].disabled).toBe(true);
  await f.user.selectOptions(select(text.form.project), id);
  expect(button(text.form.save).disabled).toBe(false);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0].projectId).toBe(id || undefined);
});
it("keeps the deleted project placeholder distinct from a project named Missing", async () => {
  const f = await fixture();
  await f.projectStore.create({ name: "Missing", type: "code" });
  const saved = await f.scheduleStore.create(scheduleInput({ projectId: "deleted-project" }));
  f.open(schedulePath(saved.id));
  await screen.findByText(text.projectDeleted);
  expect(select(text.form.project).selectedOptions[0].textContent).toBe(text.chooseProject);
  expect(button(text.form.save).disabled).toBe(true);
  await f.user.selectOptions(select(text.form.project), "missing");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0].projectId).toBe("missing");
});
it.each(["loading", "failed"])(
  "does not label unknown agent or project references deleted while %s",
  async (state) => {
    const f = await fixture();
    const saved = await f.scheduleStore.create(scheduleInput({ projectId: "app" }));
    const agents = deferred<Awaited<ReturnType<typeof f.list>>>();
    const projects = deferred<Awaited<ReturnType<typeof f.projects.list>>>();
    f.list.mockReturnValueOnce(agents.promise);
    f.projects.list.mockReturnValueOnce(projects.promise);
    f.open(schedulePath(saved.id));
    await screen.findByRole("textbox", { name: text.form.name });
    expect(screen.queryByText(text.agentDeleted)).toBeNull();
    expect(screen.queryByText(text.projectDeleted)).toBeNull();
    expect(button(text.form.save).disabled).toBe(true);
    if (state === "failed") {
      await act(async () => {
        agents.resolve({ ok: false, code: "storage" });
        projects.resolve({ ok: false, code: "storage" });
      });
      expect(await screen.findByText(text.resourcesError)).toBeTruthy();
      expect(screen.queryByText(text.agentDeleted)).toBeNull();
      expect(screen.queryByText(text.projectDeleted)).toBeNull();
      expect(button(text.form.save).disabled).toBe(true);
    } else {
      await act(async () => {
        agents.resolve({ ok: true, value: await f.store.list() });
        projects.resolve({ ok: true, value: await f.projectStore.list() });
      });
      await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
    }
  },
);
it("fills task from a template and clearing the selection never wipes edits", async () => {
  const f = await fixture();
  const template = await f.templateStore.save({ name: "Review template", text: "Template prompt" });
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: template.name });
  await f.user.selectOptions(select(text.form.pickTemplate), template.id);
  expect(textbox(text.form.task).value).toBe(template.text);
  await f.user.type(textbox(text.form.task), " with my edits");
  expect(screen.getByRole("option", { name: text.form.clearTemplate })).toBeTruthy();
  await f.user.selectOptions(select(text.form.pickTemplate), "");
  expect(textbox(text.form.task).value).toBe("Template prompt with my edits");
  await f.user.selectOptions(select(text.form.pickTemplate), "");
  expect(textbox(text.form.task).value).toBe("Template prompt with my edits");
});
it("preserves interval and cron values across tabs, previews valid cron and saves the active trigger", async () => {
  const f = await editing();
  const number = screen.getByRole("spinbutton", { name: text.intervalNumber });
  await f.user.clear(number);
  await f.user.type(number, "5");
  await f.user.selectOptions(select(text.intervalUnit), "minutes");
  await f.user.click(screen.getByRole("tab", { name: text.cron }));
  await f.user.clear(textbox(text.cronExpression));
  await f.user.type(textbox(text.cronExpression), "0 9 * * MON-FRI");
  expect(screen.getByText("At 09:00 AM, Monday through Friday")).toBeTruthy();
  expect(screen.getByText(text.cronHint)).toBeTruthy();
  await f.user.click(screen.getByRole("tab", { name: text.interval }));
  expect(
    (screen.getByRole("spinbutton", { name: text.intervalNumber }) as HTMLInputElement).value,
  ).toBe("5");
  expect(select(text.intervalUnit).value).toBe("minutes");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0].trigger).toEqual({
    kind: "interval",
    every: 5,
    unit: "minutes",
  });
  await f.user.click(screen.getByRole("tab", { name: text.cron }));
  expect(textbox(text.cronExpression).value).toBe("0 9 * * MON-FRI");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0].trigger).toEqual({
    kind: "cron",
    expression: "0 9 * * MON-FRI",
  });
});
it("blocks invalid interval, name, task and cron drafts with an inline cron error", async () => {
  const f = await editing();
  const number = screen.getByRole("spinbutton", { name: text.intervalNumber });
  for (const value of ["", "0", "1000", "1.5"]) {
    fireEvent.change(number, { target: { value } });
    expect(button(text.form.save).disabled).toBe(true);
  }
  fireEvent.change(number, { target: { value: "2" } });
  expect(button(text.form.save).disabled).toBe(false);
  fireEvent.change(textbox(text.form.name), { target: { value: " " } });
  expect(button(text.form.save).disabled).toBe(true);
  fireEvent.change(textbox(text.form.name), { target: { value: "Valid" } });
  fireEvent.change(textbox(text.form.task), { target: { value: " " } });
  expect(button(text.form.save).disabled).toBe(true);
  fireEvent.change(textbox(text.form.task), { target: { value: "Task" } });
  await f.user.click(screen.getByRole("tab", { name: text.cron }));
  for (const value of ["", "@daily", "0 0 0 * * *", "*/0 * * * *"]) {
    fireEvent.change(textbox(text.cronExpression), { target: { value } });
    expect(screen.getByText(text.cronInvalid)).toBeTruthy();
    expect(button(text.form.save).disabled).toBe(true);
  }
  fireEvent.change(textbox(text.cronExpression), { target: { value: "* * * * *" } });
  expect(screen.queryByText(text.cronInvalid)).toBeNull();
  expect(button(text.form.save).disabled).toBe(false);
  vi.spyOn(cronstrue, "toString").mockImplementation(() => {
    throw new Error("Unsupported");
  });
  fireEvent.change(textbox(text.cronExpression), { target: { value: "*/2 * * * *" } });
  expect(screen.getByText(text.cronInvalid)).toBeTruthy();
  expect(button(text.form.save).disabled).toBe(true);
});
it("confirms deletion, allows cancel and retry, and returns to the empty screen", async () => {
  const f = await editing();
  await f.user.click(button(text.form.delete));
  let dialog = within(screen.getByRole("dialog", { name: text.deleteTitle(f.saved.name) }));
  expect(dialog.getByText(text.deleteDescription)).toBeTruthy();
  await f.user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(f.schedules.delete).not.toHaveBeenCalled();
  await f.user.click(button(text.form.delete));
  dialog = within(screen.getByRole("dialog"));
  f.schedules.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(dialog.getByRole("button", { name: text.form.delete }));
  expect(await dialog.findByText(text.deleteError)).toBeTruthy();
  await f.user.click(dialog.getByRole("button", { name: text.form.delete }));
  expect(await screen.findByText(text.empty)).toBeTruthy();
  expect(location.hash).toBe("#/schedules");
  expect(await f.scheduleStore.list()).toEqual([]);
});
it("loads empty history on detail page entry without a click and shows the zero count", async () => {
  const f = await editing();
  expect(
    await screen.findByRole("heading", { name: text.history.count(0), level: 2 }),
  ).toBeTruthy();
  expect(within(historyPanel()).getByText(text.history.empty)).toBeTruthy();
  expect(f.schedules.listRuns).toHaveBeenCalledExactlyOnceWith(f.saved.id);
});
it("shows loading immediately and the count once history arrives", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.listRuns>>>();
  f.schedules.listRuns.mockReturnValueOnce(pending.promise);
  f.open(schedulePath(saved.id));
  expect(await screen.findByText(text.history.loading)).toBeTruthy();
  expect(screen.getByRole("heading", { name: text.history.title, level: 2 })).toBeTruthy();
  expect(f.schedules.listRuns).toHaveBeenCalledExactlyOnceWith(saved.id);
  await act(async () => pending.resolve({ ok: true, value: [scheduleRun()] }));
  expect(screen.getByRole("heading", { name: text.history.count(1), level: 2 })).toBeTruthy();
  expect(screen.queryByText(text.history.loading)).toBeNull();
});
it("labels blocked-only schedule results in the badge and notice", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.schedules.listRuns.mockResolvedValueOnce({
    ok: true,
    value: [scheduleRun({ guardrail: { rules: [], held: false, blocked: ["Private"] } })],
  });
  f.open(schedulePath(saved.id));
  await screen.findByRole("heading", { name: text.history.count(1) });
  const summary = historyPanel().querySelector("summary")!;
  expect(within(summary).getByText(S.sessions.trace.guardrailOutcomes.blocked)).toBeTruthy();
  expect(within(summary).queryByText(S.guardrails.flaggedStatus)).toBeNull();
  await f.user.click(summary);
  expect(within(historyPanel()).getByText(S.guardrails.blocked("Private"))).toBeTruthy();
});
it("shows run count, absolute and relative times, status badges and expandable prompt and result details", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const runs = join(f.root, "schedules", saved.id, "runs");
  for (const status of ["ran", "skipped", "failed"] as const) {
    await fs.writeFile(
      join(runs, `${status}.json`),
      JSON.stringify(
        scheduleRun({
          id: status,
          status,
          prompt: `Prompt ${status}\nFull prompt`,
          response: "  First line\n\tFull   response  ",
          reason: "Already busy",
          error: "Process failed",
        }),
      ),
    );
  }
  f.open(schedulePath(saved.id));
  expect(await screen.findByRole("heading", { name: text.history.count(3) })).toBeTruthy();
  expect(within(historyPanel()).getAllByRole("time")).toHaveLength(3);
  for (const status of ["ran", "skipped", "failed"] as const) {
    const badge = within(historyPanel()).getByText(text.history.status[status]);
    const row = badge.closest("details")!;
    expect(row.open).toBe(false);
    const summary = row.querySelector("summary")!;
    expect(isInaccessible(summary)).toBe(false);
    expect(within(summary).getByRole("time").getAttribute("datetime")).toBe(scheduleDate);
    expect(within(summary).getByText(relativeRunTime(scheduleDate))).toBeTruthy();
    const expected =
      status === "ran"
        ? "  First line\n\tFull   response  "
        : status === "failed"
          ? "Process failed"
          : "Already busy";
    const preview = status === "ran" ? "First line Full response" : expected;
    expect(within(summary).getByText(preview).textContent).toBe(preview);
    await f.user.click(summary);
    expect(row.open).toBe(true);
    expect(within(row).getByRole("heading", { name: text.history.prompt })).toBeTruthy();
    expect(row.querySelector("pre")?.textContent).toBe(`Prompt ${status}\nFull prompt`);
    const heading =
      status === "ran"
        ? text.history.response
        : status === "failed"
          ? text.history.error
          : text.history.reason;
    expect(within(row).getByRole("heading", { name: heading })).toBeTruthy();
    expect(row.querySelectorAll("pre")[1].textContent).toBe(expected);
  }
});
it("retries run history failures and resets history when selecting a different schedule", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const another = await f.scheduleStore.create(scheduleInput({ name: "Another" }));
  await f.scheduleStore.writeRun(saved.id, scheduleRun(), saved.createdAt);
  f.schedules.listRuns.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(schedulePath(saved.id));
  expect(await screen.findByText(text.history.loadError)).toBeTruthy();
  await f.user.click(button(S.common.retry));
  await screen.findByRole("heading", { name: text.history.count(1) });
  expect(screen.queryByText(text.history.loadError)).toBeNull();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.listRuns>>>();
  f.schedules.listRuns.mockReturnValueOnce(pending.promise);
  await f.user.click(await list().findByRole("link", { name: another.name }));
  expect(await screen.findByText(text.history.loading)).toBeTruthy();
  expect(screen.getByRole("heading", { name: text.history.title })).toBeTruthy();
  expect(within(historyPanel()).queryByRole("group")).toBeNull();
  await act(async () => pending.resolve({ ok: true, value: [] }));
  expect(screen.getByText(text.history.empty)).toBeTruthy();
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(3);
  expect(f.schedules.listRuns).toHaveBeenLastCalledWith(another.id);
  act(() => f.emitRunsChanged(saved.id));
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(3);
  await f.user.click(screen.getByRole("link", { name: S.nav.files }));
  await f.user.click(screen.getByRole("link", { name: S.nav.schedules }));
  await f.user.click(await list().findByRole("link", { name: another.name }));
  await screen.findByText(text.history.empty);
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(4);
});
it("formats relative times with explicit units and future dates without any timers", () => {
  const now = Date.parse(scheduleDate);
  for (const [offset, expected] of [
    [0, "Just now"],
    [60, "1 minute ago"],
    [120, "2 minutes ago"],
    [3600, "1 hour ago"],
    [7200, "2 hours ago"],
    [86400, "1 day ago"],
    [172800, "2 days ago"],
    [-60, "In 1 minute"],
    [-3600, "In 1 hour"],
    [-86400, "In 1 day"],
  ] as const) {
    expect(relativeRunTime(new Date(now - offset * 1000).toISOString(), now)).toBe(expected);
  }
});

it.each(["saved", "new"])(
  "guards unsaved %s drafts when selecting another row or a nav item",
  async (mode) => {
    const f = await fixture();
    const first = await f.scheduleStore.create(scheduleInput());
    const second = await f.scheduleStore.create(scheduleInput({ name: "Another" }));
    const route = mode === "new" ? NEW_SCHEDULE_ROUTE : schedulePath(first.id);
    f.open(route);
    await screen.findByRole("textbox", { name: text.form.name });
    fireEvent.change(textbox(text.form.name), { target: { value: "Unsaved draft" } });
    await f.user.click(await list().findByRole("link", { name: second.name }));
    let dialog = await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await f.user.click(within(dialog).getByRole("button", { name: S.builder.stay }));
    expect(location.hash).toBe(route);
    expect(textbox(text.form.name).value).toBe("Unsaved draft");
    await f.user.click(screen.getByRole("link", { name: S.nav.files }));
    dialog = await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await f.user.click(within(dialog).getByRole("button", { name: S.builder.discard }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull());
    expect(location.hash).toBe("#/files");
    expect(f.schedules.create).not.toHaveBeenCalled();
    expect(f.schedules.update).not.toHaveBeenCalled();
  },
);
it.each(["saved", "new"])(
  "leaves an untouched %s form for another row and nav item without confirmation",
  async (mode) => {
    const f = await fixture();
    const first = await f.scheduleStore.create(scheduleInput());
    const second = await f.scheduleStore.create(scheduleInput({ name: "Another" }));
    f.open(mode === "new" ? NEW_SCHEDULE_ROUTE : schedulePath(first.id));
    await screen.findByRole("textbox", { name: text.form.name });
    await f.user.click(await list().findByRole("link", { name: second.name }));
    await waitFor(() => expect(textbox(text.form.name).value).toBe(second.name));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(list().getByRole("link", { name: second.name }).hasAttribute("aria-current")).toBe(
      false,
    );
    expect(
      list()
        .getByRole("link", { name: second.name })
        .closest(".schedule-row")
        ?.getAttribute("aria-current"),
    ).toBe("page");
    await f.user.click(screen.getByRole("link", { name: S.nav.files }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);
it.each(["row toggle", "save", "revert"])("keeps the form clean after a %s", async (change) => {
  const f = await editing();
  if (change === "row toggle") {
    await f.user.click(active(text.toggleLabel(f.saved.name)));
    await waitFor(() => expect(active().checked).toBe(false));
  } else {
    fireEvent.change(textbox(text.form.name), { target: { value: "  Renamed  " } });
    if (change === "save") {
      await f.user.click(button(text.form.save));
      await screen.findByText(text.saved);
    } else fireEvent.change(textbox(text.form.name), { target: { value: f.saved.name } });
  }
  await f.user.click(screen.getByRole("link", { name: S.nav.files }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("still guards unsaved edits after syncing a row toggle", async () => {
  const f = await editing();
  fireEvent.change(textbox(text.form.task), { target: { value: "Unsaved task" } });
  await f.user.click(active(text.toggleLabel(f.saved.name)));
  await waitFor(() => expect(active().checked).toBe(false));
  await f.user.click(screen.getByRole("link", { name: S.nav.files }));
  expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
});
it("creates from the new route even when a listed schedule has the reserved id", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.schedules.list.mockResolvedValueOnce({
    ok: true,
    value: [{ ...scheduleView(saved), id: "new" }],
  });
  f.open(NEW_SCHEDULE_ROUTE);
  await list().findByRole("link", { name: saved.name });
  await screen.findByRole("option", { name: "Ada" });
  expect(textbox(text.form.name).value).toBe("");
  fireEvent.change(textbox(text.form.name), { target: { value: "Created" } });
  await f.user.selectOptions(select(text.form.agent), "ada");
  fireEvent.change(textbox(text.form.task), { target: { value: "Task" } });
  await f.user.click(button(text.form.save));
  await waitFor(() => expect(location.hash).toBe("#/schedules/created"));
  expect(f.schedules.create).toHaveBeenCalledOnce();
  expect(f.schedules.update).not.toHaveBeenCalled();
});
it("previews tab-separated cron, enables Save and persists normalized spaces", async () => {
  const f = await editing();
  await f.user.click(screen.getByRole("tab", { name: text.cron }));
  fireEvent.change(textbox(text.cronExpression), { target: { value: "0\t9 * * *" } });
  expect(screen.getByText("At 09:00 AM")).toBeTruthy();
  expect(button(text.form.save).disabled).toBe(false);
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.list())[0].trigger).toEqual({
    kind: "cron",
    expression: "0 9 * * *",
  });
  await f.user.click(screen.getByRole("link", { name: S.nav.files }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull());
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("reloads templates on entry to Schedules but not when switching rows or opening create", async () => {
  const f = await fixture();
  const first = await f.scheduleStore.create(scheduleInput());
  const second = await f.scheduleStore.create(scheduleInput({ name: "Another" }));
  f.open("#/agents");
  await waitFor(() => expect(f.templates.list).toHaveBeenCalledTimes(1));
  await f.user.click(screen.getByRole("link", { name: S.nav.schedules }));
  await list().findByRole("link", { name: first.name });
  expect(f.templates.list).toHaveBeenCalledTimes(2);
  for (const name of [first.name, second.name]) {
    await f.user.click(list().getByRole("link", { name }));
    await waitFor(() => expect(textbox(text.form.name).value).toBe(name));
    expect(f.templates.list).toHaveBeenCalledTimes(2);
  }
  await f.user.click(list().getByRole("link", { name: text.new }));
  await waitFor(() => expect(textbox(text.form.name).value).toBe(""));
  expect(f.templates.list).toHaveBeenCalledTimes(2);
  await f.user.click(screen.getByRole("link", { name: S.nav.agents }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: text.form.name })).toBeNull());
  await f.user.click(screen.getByRole("link", { name: S.nav.schedules }));
  await list().findByRole("link", { name: first.name });
  expect(f.templates.list).toHaveBeenCalledTimes(3);
});

it("reloads run history only for its schedule and unsubscribes on unmount", async () => {
  const f = await editing();
  await screen.findByText(text.history.empty);
  await f.scheduleStore.writeRun(f.saved.id, scheduleRun(), f.saved.createdAt);
  act(() => f.emitRunsChanged("another"));
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(1);
  act(() => f.emitRunsChanged(f.saved.id));
  await screen.findByText(text.history.count(1));
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(2);
  cleanup();
  act(() => f.emitRunsChanged(f.saved.id));
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(2);
});
it("keeps current rows without a loading hint until a live refresh resolves", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  await f.scheduleStore.writeRun(
    saved.id,
    scheduleRun({ response: "Previous response" }),
    saved.createdAt,
  );
  f.open(schedulePath(saved.id));
  await screen.findByRole("heading", { name: text.history.count(1) });
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.listRuns>>>();
  f.schedules.listRuns.mockReturnValueOnce(pending.promise);
  act(() => f.emitRunsChanged(saved.id));
  await waitFor(() => expect(f.schedules.listRuns).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(text.history.loading)).toBeNull();
  expect(within(historyPanel()).getByRole("heading", { name: text.history.count(1) })).toBeTruthy();
  const summary = historyPanel().querySelector("summary")!;
  expect(isInaccessible(summary)).toBe(false);
  expect(within(summary).getByText("Previous response")).toBeTruthy();
  await act(async () =>
    pending.resolve({
      ok: true,
      value: [scheduleRun({ id: "replacement", response: "Updated response" })],
    }),
  );
  expect(
    within(historyPanel().querySelector("summary")!).getByText("Updated response"),
  ).toBeTruthy();
  expect(within(historyPanel()).queryByText("Previous response")).toBeNull();
  expect(screen.queryByText(text.history.loading)).toBeNull();
});
it.each([0, 1])(
  "clears a history of %i runs after a failed live reload and retries",
  async (count) => {
    const f = await fixture();
    const saved = await f.scheduleStore.create(scheduleInput());
    if (count)
      await f.scheduleStore.writeRun(
        saved.id,
        scheduleRun({ response: "Previous response" }),
        saved.createdAt,
      );
    f.open(schedulePath(saved.id));
    await screen.findByRole("heading", { name: text.history.count(count) });
    f.schedules.listRuns.mockResolvedValueOnce({ ok: false, code: "storage" });
    act(() => f.emitRunsChanged(saved.id));
    expect(await within(historyPanel()).findByRole("alert")).toHaveProperty(
      "textContent",
      text.history.loadError,
    );
    const panel = within(historyPanel());
    expect(panel.getByRole("heading", { name: text.history.title, level: 2 })).toBeTruthy();
    expect(panel.queryByRole("heading", { name: text.history.count(count) })).toBeNull();
    expect(panel.queryByRole("group")).toBeNull();
    expect(panel.queryByText("Previous response")).toBeNull();
    expect(panel.queryByText(text.history.empty)).toBeNull();
    expect(panel.queryByText(text.history.loading)).toBeNull();
    f.schedules.listRuns.mockResolvedValueOnce({
      ok: true,
      value: [scheduleRun({ response: "Recovered response" })],
    });
    await f.user.click(panel.getByRole("button", { name: S.common.retry }));
    await screen.findByRole("heading", { name: text.history.count(1) });
    expect(
      within(historyPanel().querySelector("summary")!).getByText("Recovered response"),
    ).toBeTruthy();
    expect(within(historyPanel()).queryByRole("alert")).toBeNull();
    expect(within(historyPanel()).queryByRole("button", { name: S.common.retry })).toBeNull();
    expect(f.schedules.listRuns).toHaveBeenCalledTimes(3);
  },
);
it("shows Open session only when the run has a session ID", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  await f.scheduleStore.writeRun(
    saved.id,
    scheduleRun({ sessionId: "scheduled-session" }),
    saved.createdAt,
  );
  await f.scheduleStore.writeRun(
    saved.id,
    scheduleRun({ id: "skipped", status: "skipped", reason: "Still running" }),
    saved.createdAt,
  );
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.count(2));
  for (const row of within(historyPanel()).getAllByRole("group"))
    await f.user.click(row.querySelector("summary")!);
  const links = screen.getAllByRole("link", { name: text.history.openSession });
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute("href")).toBe("#/sessions/scheduled-session");
});
it("reloads after each change and ignores an obsolete pending result", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.listRuns>>>();
  f.schedules.listRuns.mockReturnValueOnce(pending.promise);
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.loading);
  await f.scheduleStore.writeRun(saved.id, scheduleRun(), saved.createdAt);
  act(() => f.emitRunsChanged(saved.id));
  await screen.findByText(text.history.count(1));
  await act(async () => pending.resolve({ ok: true, value: [] }));
  expect(screen.getByText(text.history.count(1))).toBeTruthy();
  await f.scheduleStore.writeRun(saved.id, scheduleRun({ id: "second" }), saved.createdAt);
  act(() => f.emitRunsChanged(saved.id));
  await screen.findByText(text.history.count(2));
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(3);
});

it("lists every run newest first regardless of file creation order", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const dates = [
    "2026-12-14T12:00:00.000Z",
    "2026-12-16T12:00:00.000Z",
    "2026-12-15T12:00:00.000Z",
  ];
  for (const [index, startedAt] of dates.entries()) {
    await f.scheduleStore.writeRun(
      saved.id,
      scheduleRun({ id: `run-${index}`, startedAt }),
      saved.createdAt,
    );
  }
  f.open(schedulePath(saved.id));
  await screen.findByRole("heading", { name: text.history.count(3) });
  expect(
    within(historyPanel())
      .getAllByRole("time")
      .map((time) => time.getAttribute("datetime")),
  ).toEqual([dates[1], dates[2], dates[0]]);
});
it.each([160, 161, 1000])(
  "caps a %i-character preview without changing the expanded text",
  async (length) => {
    const f = await fixture();
    const saved = await f.scheduleStore.create(scheduleInput());
    const response = "x".repeat(length);
    const prompt = "Full prompt\n".repeat(100);
    await f.scheduleStore.writeRun(saved.id, scheduleRun({ response, prompt }), saved.createdAt);
    f.open(schedulePath(saved.id));
    await screen.findByRole("heading", { name: text.history.count(1) });
    const row = historyPanel().querySelector("details")!;
    const preview = length > 160 ? "x".repeat(160) + "..." : response;
    expect(within(row.querySelector("summary")!).getByText(preview).textContent).toBe(preview);
    await f.user.click(row.querySelector("summary")!);
    expect(row.open).toBe(true);
    expect(Array.from(row.querySelectorAll("pre"), (block) => block.textContent)).toEqual([
      prompt,
      response,
    ]);
  },
);
it("keeps an emoji intact when it straddles the preview cutoff", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const response = "x".repeat(159) + "😀remaining text";
  await f.scheduleStore.writeRun(saved.id, scheduleRun({ response }), saved.createdAt);
  f.open(schedulePath(saved.id));
  await screen.findByRole("heading", { name: text.history.count(1) });
  const row = historyPanel().querySelector("details")!;
  const preview = "x".repeat(159) + "😀...";
  expect(within(row.querySelector("summary")!).getByText(preview).textContent).toBe(preview);
  await f.user.click(row.querySelector("summary")!);
  expect(within(row).getByText(response).textContent).toBe(response);
});
it("uses focusable native details summaries that expand full prompts and results on click", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const result = "Full result\nSecond line";
  const prompt = "Full prompt\nTask details";
  for (const status of ["ran", "failed", "skipped"] as const) {
    await f.scheduleStore.writeRun(
      saved.id,
      scheduleRun({ id: status, status, prompt, response: result, error: result, reason: result }),
      saved.createdAt,
    );
  }
  f.open(schedulePath(saved.id));
  await screen.findByRole("heading", { name: text.history.count(3) });
  const rows = historyPanel().querySelectorAll("details");
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    const summary = row.querySelector("summary")!;
    expect(row.firstElementChild).toBe(summary);
    summary.focus();
    expect(document.activeElement).toBe(summary);
    expect(row.open).toBe(false);
    await f.user.click(summary);
    expect(row.open).toBe(true);
    expect(within(row).getByRole("heading", { name: text.history.prompt })).toBeTruthy();
    expect(Array.from(row.querySelectorAll("pre"), (block) => block.textContent)).toEqual([
      prompt,
      result,
    ]);
    await f.user.click(summary);
    expect(row.open).toBe(false);
  }
});
it("ignores a pending history result after switching schedules", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const another = await f.scheduleStore.create(scheduleInput({ name: "Another" }));
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.listRuns>>>();
  f.schedules.listRuns.mockReturnValueOnce(pending.promise);
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.loading);
  await f.user.click(await list().findByRole("link", { name: another.name }));
  await screen.findByRole("heading", { name: text.history.count(0) });
  await act(async () => pending.resolve({ ok: true, value: [scheduleRun()] }));
  expect(screen.getByRole("heading", { name: text.history.count(0) })).toBeTruthy();
  expect(within(historyPanel()).queryByRole("group")).toBeNull();
  expect(f.schedules.listRuns).toHaveBeenCalledTimes(2);
});

async function controls(input: Partial<ScheduleInput> = {}) {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput(input));
  const nextRun = new Date(Date.now() + 60_000).toISOString();
  f.schedules.status.mockResolvedValue({
    ok: true,
    value: { running: false, ...(saved.enabled ? { nextRun } : {}) },
  });
  f.open(schedulePath(saved.id));
  await waitFor(() => expect(button(text.controls.runNow).disabled).toBe(false));
  return { ...f, saved, nextRun };
}
it.each(["#/schedules", NEW_SCHEDULE_ROUTE, "#/schedules/unknown"])(
  "hides manual controls on %s",
  async (route) => {
    const f = await fixture();
    f.open(route);
    await screen.findByRole("link", { name: text.new });
    expect(screen.queryByRole("button", { name: text.controls.runNow })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull();
    expect(f.schedules.status).not.toHaveBeenCalled();
  },
);
it("places saved controls outside the edit form above history", async () => {
  await controls();
  const run = button(text.controls.runNow);
  expect(run.closest("form")).toBeNull();
  expect(
    run.compareDocumentPosition(historyPanel()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});
it("shows Running immediately after success without an event and reloads when the run finishes", async () => {
  const f = await controls();
  f.schedules.runNow.mockResolvedValueOnce({ ok: true, value: { ok: true } });
  const refreshing = deferred<Awaited<ReturnType<typeof f.schedules.status>>>();
  f.schedules.status.mockReturnValueOnce(refreshing.promise);
  await f.user.click(button(text.controls.runNow));
  expect(button(text.controls.running).disabled).toBe(true);
  expect(f.schedules.runNow).toHaveBeenCalledExactlyOnceWith(f.saved.id);
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: false, nextRun: f.nextRun } });
  act(() => f.emitStatusChanged(f.saved.id));
  await waitFor(() => expect(button(text.controls.runNow).disabled).toBe(false));
  await act(async () => refreshing.resolve({ ok: true, value: { running: true } }));
  expect(button(text.controls.runNow).disabled).toBe(false);
});
it("loads a running schedule with a disabled button and refreshes on statusChanged", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: true } });
  f.open(schedulePath(saved.id));
  expect(
    ((await screen.findByRole("button", { name: text.controls.running })) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: false } });
  act(() => f.emitStatusChanged(saved.id));
  await waitFor(() => expect(button(text.controls.runNow).disabled).toBe(false));
});
it("disables Run now during its request and clears an inline error on the next action", async () => {
  const f = await controls();
  f.schedules.runNow.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "alreadyRunning" },
  });
  await f.user.click(button(text.controls.runNow));
  expect(await screen.findByText(text.controls.alreadyRunning)).toBeTruthy();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.runNow>>>();
  f.schedules.runNow.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.controls.runNow));
  expect(button(text.controls.runNow).disabled).toBe(true);
  expect(screen.queryByText(text.controls.alreadyRunning)).toBeNull();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(text.controls.runError)).toBeTruthy();
  expect(button(text.controls.runNow).disabled).toBe(false);
});
it.each(["notFound", "notRunning"] as const)(
  "shows the Run now %s refusal inline",
  async (reason) => {
    const f = await controls();
    f.schedules.runNow.mockResolvedValueOnce({ ok: true, value: { ok: false, reason } });
    await f.user.click(button(text.controls.runNow));
    expect(await screen.findByText(text.controls[reason])).toBeTruthy();
  },
);
it("names today's slot and another day's slot in local time", () => {
  const now = new Date(2026, 11, 17, 12).getTime();
  expect(text.controls.skip(new Date(2026, 11, 17, 15).toISOString(), now)).toBe(
    "Skip the 3:00 PM run",
  );
  expect(text.controls.skip(new Date(2026, 11, 19, 15).toISOString(), now)).toBe(
    "Skip the Dec 19, 3:00 PM run",
  );
  expect(text.controls.skipped(new Date(2026, 11, 19, 15).toISOString(), now)).toBe(
    "Next run skipped: Dec 19, 3:00 PM",
  );
});
it.each([0, 2])("renders the skip label for a slot %s days from today", async (days) => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(23, 59, 0, 0);
  const nextRun = date.toISOString();
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: false, nextRun } });
  f.open(schedulePath(saved.id));
  expect(await screen.findByRole("button", { name: text.controls.skip(nextRun) })).toBeTruthy();
});
it("allows Run now on a disabled schedule and hides skip even with a stale status", async () => {
  const f = await controls({ enabled: false });
  expect(button(text.controls.runNow).disabled).toBe(false);
  expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull();
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: false, nextRun: f.nextRun } });
  act(() => f.emitStatusChanged(f.saved.id));
  await waitFor(() => expect(f.schedules.status).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull();
});
it("hides skip when no upcoming slot exists", async () => {
  const f = await controls();
  f.schedules.status.mockResolvedValue({ ok: true, value: { running: false } });
  act(() => f.emitStatusChanged(f.saved.id));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull());
});
it("disables skip during its call and replaces it with the named skipped line", async () => {
  const f = await controls();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.skipNext>>>();
  f.schedules.skipNext.mockReturnValueOnce(pending.promise);
  await f.user.click(button(text.controls.skip(f.nextRun)));
  expect(button(text.controls.skip(f.nextRun)).disabled).toBe(true);
  f.schedules.status.mockResolvedValue({
    ok: true,
    value: { running: false, nextRun: f.nextRun, skippedRun: f.nextRun },
  });
  await act(async () => pending.resolve({ ok: true, value: { ok: true, slot: f.nextRun } }));
  expect(await screen.findByText(text.controls.skipped(f.nextRun))).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull();
  expect(f.schedules.skipNext).toHaveBeenCalledExactlyOnceWith(f.saved.id, f.nextRun);
});
it.each(["notFound", "disabled", "noUpcomingSlot", "alreadySkipped"] as const)(
  "shows the skip %s refusal inline",
  async (reason) => {
    const f = await controls();
    f.schedules.skipNext.mockResolvedValueOnce({ ok: true, value: { ok: false, reason } });
    await f.user.click(button(text.controls.skip(f.nextRun)));
    expect(await screen.findByText(text.controls[reason])).toBeTruthy();
  },
);
it("shows a stale-slot refusal and refreshes the skip label to the new time", async () => {
  const f = await controls();
  const nextRun = new Date(Date.parse(f.nextRun) + 60_000).toISOString();
  f.schedules.skipNext.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "slotChanged" },
  });
  f.schedules.status.mockResolvedValueOnce({ ok: true, value: { running: false, nextRun } });
  await f.user.click(button(text.controls.skip(f.nextRun)));
  expect(await screen.findByText(text.controls.slotChanged)).toBeTruthy();
  expect(await screen.findByRole("button", { name: text.controls.skip(nextRun) })).toBeTruthy();
  expect(screen.queryByRole("button", { name: text.controls.skip(f.nextRun) })).toBeNull();
  expect(f.schedules.skipNext).toHaveBeenCalledExactlyOnceWith(f.saved.id, f.nextRun);
  expect(f.schedules.status).toHaveBeenCalledTimes(2);
});
it("shows a stopped scheduler skip refusal as an inline skip error", async () => {
  const f = await controls();
  f.schedules.skipNext.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "notRunning" },
  });
  await f.user.click(button(text.controls.skip(f.nextRun)));
  expect(await screen.findByText(text.controls.skipError)).toBeTruthy();
  expect(button(text.controls.skip(f.nextRun)).disabled).toBe(false);
});
it("shows a skip storage error and clears it on the next action", async () => {
  const f = await controls();
  f.schedules.skipNext.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(button(text.controls.skip(f.nextRun)));
  expect(await screen.findByText(text.controls.skipError)).toBeTruthy();
  f.schedules.runNow.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "notRunning" },
  });
  await f.user.click(button(text.controls.runNow));
  expect(screen.queryByText(text.controls.skipError)).toBeNull();
  expect(await screen.findByText(text.controls.notRunning)).toBeTruthy();
});
it("reloads status for this schedule only on either event and unsubscribes on unmount", async () => {
  const f = await controls();
  expect(f.schedules.status).toHaveBeenCalledTimes(1);
  act(() => {
    f.emitStatusChanged("another");
    f.emitRunsChanged("another");
  });
  expect(f.schedules.status).toHaveBeenCalledTimes(1);
  act(() => f.emitStatusChanged(f.saved.id));
  await waitFor(() => expect(f.schedules.status).toHaveBeenCalledTimes(2));
  act(() => f.emitRunsChanged(f.saved.id));
  await waitFor(() => expect(f.schedules.status).toHaveBeenCalledTimes(3));
  cleanup();
  act(() => {
    f.emitStatusChanged(f.saved.id);
    f.emitRunsChanged(f.saved.id);
  });
  expect(f.schedules.status).toHaveBeenCalledTimes(3);
});
it("resets status by schedule key and ignores an obsolete status response", async () => {
  const f = await fixture();
  const first = await f.scheduleStore.create(scheduleInput());
  const second = await f.scheduleStore.create(scheduleInput({ name: "Second" }));
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.status>>>();
  f.schedules.status.mockReturnValueOnce(pending.promise);
  f.open(schedulePath(first.id));
  await screen.findByRole("button", { name: text.controls.runNow });
  await f.user.click(await list().findByRole("link", { name: second.name }));
  await waitFor(() => expect(button(text.controls.runNow).disabled).toBe(false));
  await act(async () => pending.resolve({ ok: true, value: { running: true } }));
  expect(button(text.controls.runNow).disabled).toBe(false);
  act(() => {
    f.emitStatusChanged(first.id);
    f.emitRunsChanged(first.id);
  });
  expect(f.schedules.status).toHaveBeenCalledTimes(2);
});
it("refreshes status after saving or toggling the saved schedule", async () => {
  const f = await controls();
  await f.user.click(active(text.toggleLabel(f.saved.name)));
  await waitFor(() => expect(f.schedules.status).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("button", { name: /^Skip the / })).toBeNull();
  fireEvent.change(textbox(text.form.name), { target: { value: "Edited" } });
  await f.user.click(button(text.form.save));
  await waitFor(() => expect(f.schedules.status).toHaveBeenCalledTimes(3));
});
it("retries a failed status load", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.schedules.status.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(schedulePath(saved.id));
  expect(await screen.findByText(text.controls.statusError)).toBeTruthy();
  await f.user.click(button(S.common.retry));
  await waitFor(() => expect(button(text.controls.runNow).disabled).toBe(false));
  expect(screen.queryByText(text.controls.statusError)).toBeNull();
});
it("shows a muted outline Manual badge after status for manual runs only", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  await f.scheduleStore.writeRun(
    saved.id,
    scheduleRun({ trigger: "manual", status: "skipped", reason: text.reasons.manualSkip }),
    saved.createdAt,
  );
  await f.scheduleStore.writeRun(saved.id, scheduleRun({ id: "scheduled" }), saved.createdAt);
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.count(2));
  const manual = within(historyPanel()).getByText(text.history.manual);
  expect(manual.getAttribute("data-slot")).toBe("badge");
  expect(manual.className).toContain("border");
  expect(manual.className).toContain("text-muted-foreground");
  expect(manual.previousElementSibling?.textContent).toBe(text.history.status.skipped);
  expect(within(historyPanel()).getAllByText(text.history.manual)).toHaveLength(1);
});

async function outputEditing() {
  const f = await fixture();
  const project = (await f.projectStore.list())[0];
  await f.projectStore.update(project.id, { name: project.name, type: "code", localPath: f.root });
  const saved = await f.scheduleStore.create(
    scheduleInput({ projectId: project.id, output: { file: "notes/log.md", notify: true } }),
  );
  f.open(schedulePath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  await waitFor(() => expect(textbox(text.output.file).disabled).toBe(false));
  await waitFor(() => expect(active(text.output.notify).disabled).toBe(false));
  return { ...f, saved, project };
}
it("renders and saves independent Output settings and shows saved settings on the detail page", async () => {
  const f = await outputEditing();
  expect(screen.getByRole("group", { name: text.output.title })).toBeTruthy();
  expect(textbox(text.output.file).placeholder).toBe(text.output.placeholder);
  expect(textbox(text.output.file).value).toBe("notes/log.md");
  expect(active(text.output.notify).checked).toBe(true);
  expect(screen.getByText(text.output.privacy)).toBeTruthy();
  expect(screen.getByText(text.output.writesTo("notes/log.md"))).toBeTruthy();
  expect(screen.getByText(text.output.notifies)).toBeTruthy();
  await f.user.clear(textbox(text.output.file));
  await f.user.type(textbox(text.output.file), "reports/daily.md");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.get(f.saved.id))?.output).toEqual({
    file: "reports/daily.md",
    notify: true,
  });
  expect(screen.getByText(text.output.writesTo("reports/daily.md"))).toBeTruthy();
  await f.user.clear(textbox(text.output.file));
  await f.user.click(active(text.output.notify));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(await f.scheduleStore.get(f.saved.id)).not.toHaveProperty("output");
});
it("keeps a disabled file draft when switching projects but omits it from the save", async () => {
  const f = await outputEditing();
  await f.user.selectOptions(select(text.form.project), "");
  expect(textbox(text.output.file).disabled).toBe(true);
  expect(textbox(text.output.file).value).toBe("notes/log.md");
  expect(screen.getByText(text.output.noFolder)).toBeTruthy();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.get(f.saved.id))?.output).toEqual({ notify: true });
  await f.user.selectOptions(select(text.form.project), f.project.id);
  expect(textbox(text.output.file).disabled).toBe(false);
  expect(textbox(text.output.file).value).toBe("notes/log.md");
});
it("trims file output before saving and omits whitespace-only file settings", async () => {
  const f = await outputEditing();
  await f.user.clear(textbox(text.output.file));
  await f.user.type(textbox(text.output.file), "  notes / daily log.md  ");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update).toHaveBeenLastCalledWith(
    f.saved.id,
    expect.objectContaining({ output: { file: "notes / daily log.md", notify: true } }),
  );
  expect((await f.scheduleStore.get(f.saved.id))?.output).toEqual({
    file: "notes / daily log.md",
    notify: true,
  });
  await f.user.clear(textbox(text.output.file));
  await f.user.type(textbox(text.output.file), "   ");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update).toHaveBeenLastCalledWith(
    f.saved.id,
    expect.objectContaining({ output: { notify: true } }),
  );
  await f.user.click(active(text.output.notify));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update.mock.calls.at(-1)![1]).not.toHaveProperty("output");
  expect(await f.scheduleStore.get(f.saved.id)).not.toHaveProperty("output");
});
it("disables file output for a project without a local folder and notifications when unsupported", async () => {
  const f = await fixture();
  f.schedules.notificationsSupported.mockResolvedValueOnce({ ok: true, value: false });
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: "App" });
  await f.user.selectOptions(select(text.form.project), (await f.projectStore.list())[0].id);
  expect(textbox(text.output.file).disabled).toBe(true);
  expect(screen.getByText(text.output.noFolder)).toBeTruthy();
  expect(await screen.findByText(text.output.unsupported)).toBeTruthy();
  expect(active(text.output.notify).disabled).toBe(true);
  expect(screen.getByText(text.output.privacy)).toBeTruthy();
});
it("shows main-process file validation errors inline without losing the draft", async () => {
  const f = await outputEditing();
  await f.user.clear(textbox(text.output.file));
  await f.user.type(textbox(text.output.file), "../private.md");
  await f.user.click(button(text.form.save));
  expect(await screen.findByText(text.output.invalidFile)).toBeTruthy();
  expect(textbox(text.output.file).getAttribute("aria-invalid")).toBe("true");
  expect(textbox(text.output.file).value).toBe("../private.md");
  expect((await f.scheduleStore.get(f.saved.id))?.output?.file).toBe("notes/log.md");
  await f.user.clear(textbox(text.output.file));
  await f.user.type(textbox(text.output.file), "notes/fixed.md");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(screen.queryByText(text.output.invalidFile)).toBeNull();
});
it("creates output settings through the new schedule form", async () => {
  const f = await fixture();
  const project = (await f.projectStore.list())[0];
  await f.projectStore.update(project.id, { name: project.name, type: "code", localPath: f.root });
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  await f.user.type(textbox(text.form.name), "Output schedule");
  await f.user.selectOptions(select(text.form.agent), "ada");
  await f.user.selectOptions(select(text.form.project), project.id);
  await f.user.type(textbox(text.form.task), "Review");
  await f.user.type(textbox(text.output.file), "notes/new.md");
  await f.user.click(active(text.output.notify));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.output.writesTo("notes/new.md"));
  expect((await f.scheduleStore.list())[0].output).toEqual({ file: "notes/new.md", notify: true });
});
it("shows outputError both in the collapsed summary and expanded run", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const outputError = text.output.writeError("notes/log.md");
  await f.scheduleStore.writeRun(saved.id, scheduleRun({ outputError }), saved.createdAt);
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.count(1));
  const summary = historyPanel().querySelector("summary")!;
  expect(within(summary).getByText(outputError).classList.contains("hint")).toBe(true);
  await f.user.click(summary);
  expect(
    within(historyPanel()).getByRole("heading", { name: text.history.outputError }),
  ).toBeTruthy();
  expect(within(historyPanel()).getAllByText(outputError)).toHaveLength(2);
});

const webhookUrl = "https://hooks.example.test/private/path?token=fixture";
const secretField = () => screen.getByLabelText(text.webhook.secret) as HTMLInputElement;
async function webhookEditing(savedSecret = true) {
  const f = await fixture();
  const saved = await f.scheduleStore.create({
    ...scheduleInput(),
    output: {
      webhook: { url: webhookUrl, ...(savedSecret ? { secret: "original-test-secret" } : {}) },
    },
  });
  f.open(schedulePath(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  await waitFor(() => {
    expect(secretField().disabled).toBe(false);
    expect(select(text.form.agent).disabled).toBe(false);
    expect(select(text.form.project).disabled).toBe(false);
  });
  return { ...f, saved, account: `schedule-webhook:${saved.id}` };
}
it("renders webhook fields, a saved-secret placeholder and only the webhook host in the output summary", async () => {
  const f = await webhookEditing();
  expect(textbox(text.webhook.url).value).toBe(webhookUrl);
  expect(secretField().type).toBe("password");
  expect(secretField().value).toBe("");
  expect(secretField().placeholder).toBe(text.webhook.savedSecret);
  expect(screen.getByText(text.webhook.hint)).toBeTruthy();
  expect(screen.getByText(text.webhook.secretHint)).toBeTruthy();
  expect(button(text.webhook.removeSecret)).toBeTruthy();
  expect(screen.getByText(text.webhook.sendsTo("hooks.example.test"))).toBeTruthy();
  expect(screen.queryByText(webhookUrl)).toBeNull();
  expect(screen.queryByText("original-test-secret")).toBeNull();
  await f.user.type(textbox(text.form.task), " Changed");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update).toHaveBeenLastCalledWith(
    f.saved.id,
    expect.objectContaining({ output: { webhook: { url: webhookUrl } } }),
  );
  expect(await f.keychain.get(f.account)).toBe("original-test-secret");
});
it("replaces a saved secret, clears the password after saving, and removes it explicitly", async () => {
  const f = await webhookEditing();
  await f.user.type(secretField(), "  replacement-test-secret  ");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(await f.keychain.get(f.account)).toBe("replacement-test-secret");
  expect(secretField().value).toBe("");
  expect(secretField().placeholder).toBe(text.webhook.savedSecret);
  await f.user.click(button(text.webhook.removeSecret));
  expect(secretField().placeholder).toBe("");
  expect(screen.queryByRole("button", { name: text.webhook.removeSecret })).toBeNull();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(f.schedules.update).toHaveBeenLastCalledWith(
    f.saved.id,
    expect.objectContaining({ output: { webhook: { url: webhookUrl, secret: null } } }),
  );
  expect(await f.keychain.get(f.account)).toBeUndefined();
  expect(secretField().value).toBe("");
  await f.user.type(secretField(), "new-test-secret");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(secretField().value).toBe("");
  expect(secretField().placeholder).toBe(text.webhook.savedSecret);
});
it("clearing the URL removes its secret and the output summary", async () => {
  const f = await webhookEditing();
  await f.user.clear(textbox(text.webhook.url));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(await f.keychain.get(f.account)).toBeUndefined();
  expect((await f.scheduleStore.get(f.saved.id))?.output).toBeUndefined();
  expect(screen.queryByText(text.webhook.sendsTo("hooks.example.test"))).toBeNull();
  expect(secretField().placeholder).toBe("");
});
it.each([
  "http://example.test",
  "https://user:pass@example.test",
  "https://example.test/space here",
  "x".repeat(2001),
])("validates webhook URL inline before saving: %s", async (url) => {
  const f = await webhookEditing(false);
  fireEvent.change(textbox(text.webhook.url), { target: { value: url } });
  expect(screen.getByText(text.webhook.invalidUrl)).toBeTruthy();
  expect(textbox(text.webhook.url).getAttribute("aria-invalid")).toBe("true");
  expect(button(text.form.save).disabled).toBe(true);
  expect(f.schedules.update).not.toHaveBeenCalled();
  fireEvent.change(textbox(text.webhook.url), { target: { value: "https://example.test/valid" } });
  expect(screen.queryByText(text.webhook.invalidUrl)).toBeNull();
  expect(button(text.form.save).disabled).toBe(false);
});
it.each([" ", "s".repeat(513), "bad\x7fsecret", "bad\u0100secret"])(
  "validates webhook secret inline: %j",
  async (secret) => {
    const f = await webhookEditing(false);
    fireEvent.change(secretField(), { target: { value: secret } });
    expect(screen.getByText(text.webhook.invalidSecret)).toBeTruthy();
    expect(secretField().getAttribute("aria-invalid")).toBe("true");
    expect(button(text.form.save).disabled).toBe(true);
    expect(f.schedules.update).not.toHaveBeenCalled();
    fireEvent.change(secretField(), { target: { value: "valid-test-secret" } });
    expect(screen.queryByText(text.webhook.invalidSecret)).toBeNull();
    expect(button(text.form.save).disabled).toBe(false);
  },
);
it("disables secrets with a hint when keychain is unavailable but saves a webhook URL", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.keychain.available.mockResolvedValue(false);
  f.open(schedulePath(saved.id));
  await screen.findByText(text.webhook.unavailable);
  expect(secretField().disabled).toBe(true);
  await f.user.type(textbox(text.webhook.url), "https://example.test/hook");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.get(saved.id))?.output).toEqual({
    webhook: { url: "https://example.test/hook" },
  });
  expect(f.keychain.set).not.toHaveBeenCalled();
});
it("keeps the password draft and a safe inline error when keychain save fails, then retries", async () => {
  const f = await webhookEditing(false);
  f.keychain.set.mockRejectedValueOnce(new Error("private tool output"));
  await f.user.type(secretField(), "draft-secret");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.webhook.keychainSaveError);
  expect(secretField().value).toBe("draft-secret");
  expect(screen.queryByText("private tool output")).toBeNull();
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect(secretField().value).toBe("");
});
it("creates webhook output through the new schedule form", async () => {
  const f = await fixture();
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  expect(secretField().disabled).toBe(true);
  await f.user.type(textbox(text.form.name), "Webhook schedule");
  await f.user.selectOptions(select(text.form.agent), "ada");
  await f.user.type(textbox(text.form.task), "Send a report.");
  await f.user.type(textbox(text.webhook.url), webhookUrl);
  await waitFor(() => expect(secretField().disabled).toBe(false));
  await f.user.type(secretField(), "new-schedule-secret");
  await f.user.click(button(text.form.save));
  await screen.findByText(text.webhook.sendsTo("hooks.example.test"));
  expect(secretField().value).toBe("");
  expect(secretField().placeholder).toBe(text.webhook.savedSecret);
  expect(await f.keychain.get("schedule-webhook:webhook-schedule")).toBe("new-schedule-secret");
});
it("shows Webhook failed alongside an output error in collapsed and expanded run history", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const outputError = text.output.writeError("notes/log.md");
  await f.scheduleStore.writeRun(
    saved.id,
    scheduleRun({ outputError, webhookError: "HTTP 500" }),
    saved.createdAt,
  );
  f.open(schedulePath(saved.id));
  await screen.findByText(text.history.webhookError("HTTP 500"));
  const summary = historyPanel().querySelector("summary")!;
  expect(
    within(summary).getByText(text.history.webhookError("HTTP 500")).classList.contains("hint"),
  ).toBe(true);
  expect(within(summary).getByText(outputError)).toBeTruthy();
  await f.user.click(summary);
  expect(
    within(historyPanel()).getByRole("heading", { name: text.history.webhookError() }),
  ).toBeTruthy();
  expect(
    within(historyPanel()).getByRole("heading", { name: text.history.outputError }),
  ).toBeTruthy();
  expect(within(historyPanel()).getByText("HTTP 500")).toBeTruthy();
  expect(within(summary).getByText(text.history.status.ran)).toBeTruthy();
});
it("routes notification open events to the schedule with Run history and null to the list", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  f.open("#/sessions");
  await act(async () => f.emitScheduleOpen(saved.id));
  await screen.findByRole("textbox", { name: text.form.name });
  expect(location.hash).toBe(schedulePath(saved.id));
  expect(await screen.findByText(text.history.count(0))).toBeTruthy();
  await act(async () => f.emitScheduleOpen(null));
  await screen.findByText(screenCopy.allSchedules);
  expect(location.hash).toBe("#/schedules");
});

it.each(["clear URL", "remove secret"])(
  "allows %s with a saved secret and an unavailable keychain",
  async (kind) => {
    const f = await fixture();
    const saved = await f.scheduleStore.create({
      ...scheduleInput(),
      output: { webhook: { url: webhookUrl, secret: "saved-secret" } },
    });
    f.keychain.available.mockResolvedValue(false);
    f.keychain.delete.mockClear();
    f.open(schedulePath(saved.id));
    await screen.findByText(text.webhook.unavailable);
    expect(secretField().disabled).toBe(true);
    expect(button(text.webhook.removeSecret).disabled).toBe(false);
    if (kind === "clear URL") await f.user.clear(textbox(text.webhook.url));
    else await f.user.click(button(text.webhook.removeSecret));
    await f.user.click(button(text.form.save));
    await screen.findByText(text.saved);
    expect((await f.scheduleStore.get(saved.id))?.output).toEqual(
      kind === "clear URL" ? undefined : { webhook: { url: webhookUrl } },
    );
    expect(f.keychain.delete).not.toHaveBeenCalled();
  },
);
it("disables the secret field and Remove secret when the URL is empty", async () => {
  const f = await webhookEditing();
  await f.user.clear(textbox(text.webhook.url));
  expect(secretField().disabled).toBe(true);
  expect(button(text.webhook.removeSecret).disabled).toBe(true);
  expect(screen.getByText(text.webhook.urlRequired)).toBeTruthy();
  await f.user.type(secretField(), "cannot-type");
  expect(secretField().value).toBe("");
  await f.user.type(textbox(text.webhook.url), webhookUrl);
  expect(secretField().disabled).toBe(false);
  expect(button(text.webhook.removeSecret).disabled).toBe(false);
});
it("disables the secret field while keychain availability is pending but permits URL-only saves", async () => {
  const f = await fixture();
  const saved = await f.scheduleStore.create(scheduleInput());
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.keychainAvailable>>>();
  f.schedules.keychainAvailable.mockReturnValue(pending.promise);
  f.open(schedulePath(saved.id));
  await screen.findByRole("textbox", { name: text.webhook.url });
  await f.user.type(textbox(text.webhook.url), webhookUrl);
  expect(secretField().disabled).toBe(true);
  expect(screen.queryByText(text.webhook.unavailable)).toBeNull();
  await waitFor(() => expect(button(text.form.save).disabled).toBe(false));
  await f.user.click(button(text.form.save));
  await screen.findByText(text.saved);
  expect((await f.scheduleStore.get(saved.id))?.output).toEqual({ webhook: { url: webhookUrl } });
  expect(secretField().disabled).toBe(true);
  await act(async () => pending.resolve({ ok: true, value: true }));
  await waitFor(() => expect(secretField().disabled).toBe(false));
});

it("keeps desktop-only schedule fields read-only in a browser while other fields can be edited", async () => {
  const f = await fixture();
  Object.assign(window.loom, { isWebBrowser: true });
  f.open(NEW_SCHEDULE_ROUTE);
  await screen.findByRole("option", { name: "Ada" });
  expect((screen.getByRole("tab", { name: text.watch.title }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(textbox(text.output.file).readOnly).toBe(true);
  expect(textbox(text.webhook.url).readOnly).toBe(true);
  expect(secretField().readOnly).toBe(true);
  expect(screen.getAllByText(S.browserAccess.desktopOnly).length).toBeGreaterThanOrEqual(3);
  await f.user.type(textbox(text.form.name), "Browser schedule");
  expect(textbox(text.form.name).value).toBe("Browser schedule");
});
