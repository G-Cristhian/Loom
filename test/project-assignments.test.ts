// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { agentPath, projectPath } from "../ui/src/lib/hash-router";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge, textbox } from "./fake-bridge.js";

const agents = [
  savedAgent({ identity: { name: "Ada", role: "Builder", color: "blue" } }),
  savedAgent({ identity: { name: "Grace", role: "Reviewer", color: "violet" } }),
  savedAgent({ identity: { name: "Lin", role: "Writer", color: "green" } }),
];
const main = () => within(screen.getByRole("main"));
const assigned = () => within(main().getByRole("region", { name: S.projects.assigned.title }));
const assignedProjects = () => within(main().getByRole("region", { name: S.profile.assignedTo }));
const addButton = () => assigned().getByRole("button", { name: S.projects.assigned.add }) as HTMLButtonElement;
const removeButton = (name: string) => assigned().getByRole("button", { name: `${S.common.remove} ${name}` }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

async function fixture(ids: string[] = [], deleted: string[] = []) {
  const bridge = await installFakeBridge(agents, [{ type: "code", name: "App", description: "Project notes" }]);
  const project = await bridge.projectStore.setAgents("app", ids);
  for (const id of deleted) await bridge.store.delete(id);
  return { bridge, project };
}

async function openProject() {
  history.replaceState(null, "", projectPath("app"));
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByRole("heading", { name: "App", level: 1 });
  await waitFor(() => expect(assigned().queryByText(S.projects.assigned.loading)).toBeNull());
  return user;
}

async function chooseAgent(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(addButton());
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.assigned.dialogTitle }));
  await user.click(dialog.getByRole("button", { name }));
}

it("lists assigned agents in saved order with color dots, profile links and named Remove buttons", async () => {
  await fixture(["grace", "ada"]);
  const user = await openProject();
  const region = main().getByRole("region", { name: S.projects.assigned.title });
  expect(region.classList.contains("profile-wide")).toBe(true);
  expect(main().getAllByRole("heading", { level: 2 }).at(-1)?.textContent).toBe(S.projects.assigned.title);
  const rows = assigned().getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByRole("link").textContent)).toEqual(["Grace", "Ada"]);
  for (const [index, id, name, color] of [[0, "grace", "Grace", "violet"], [1, "ada", "Ada", "blue"]] as const) {
    expect(within(rows[index]).getByRole("link", { name }).getAttribute("href")).toBe(agentPath(id));
    expect(rows[index].querySelector(".agent-dot")?.getAttribute("data-color")).toBe(color);
    expect(rows[index].querySelector(".agent-dot")?.getAttribute("aria-hidden")).toBe("true");
    expect(removeButton(name).textContent).toBe(S.common.remove);
  }
  await user.click(assigned().getByRole("link", { name: "Grace" }));
  await main().findByRole("heading", { name: "Grace", level: 1 });
  expect(assignedProjects().getByRole("link", { name: "App" }).getAttribute("href")).toBe(projectPath("app"));
});

it("offers only unassigned agents and appends a choice without reloading either list", async () => {
  const { bridge } = await fixture(["grace"]);
  const user = await openProject();
  await user.click(addButton());
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.assigned.dialogTitle }));
  const rows = dialog.getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByRole("button").textContent)).toEqual(["Ada", "Lin"]);
  expect(rows.map((row) => row.querySelector(".agent-dot")?.getAttribute("data-color"))).toEqual(["blue", "green"]);
  expect(dialog.queryByRole("button", { name: "Grace" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Ada" }));
  await assigned().findByRole("link", { name: "Ada" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(assigned().getAllByRole("link").map((link) => link.textContent)).toEqual(["Grace", "Ada"]);
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", ["grace", "ada"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace", "ada"]);
  expect(bridge.projects.list).toHaveBeenCalledOnce();
  expect(bridge.list).toHaveBeenCalledOnce();
});

it("silently skips deleted agents while preserving their ids during add and remove", async () => {
  const { bridge } = await fixture(["grace", "ada"], ["grace"]);
  const user = await openProject();
  expect(assigned().getAllByRole("link").map((link) => link.textContent)).toEqual(["Ada"]);
  expect(assigned().queryByText("grace")).toBeNull();
  expect(assigned().queryByText(S.teams.detail.deleted)).toBeNull();
  expect(assigned().queryByRole("alert")).toBeNull();
  await chooseAgent(user, "Lin");
  await assigned().findByRole("link", { name: "Lin" });
  expect(bridge.projects.setAgents).toHaveBeenLastCalledWith("app", ["grace", "ada", "lin"]);
  await user.click(removeButton("Ada"));
  await waitFor(() => expect(assigned().queryByRole("link", { name: "Ada" })).toBeNull());
  expect(bridge.projects.setAgents).toHaveBeenLastCalledWith("app", ["grace", "lin"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace", "lin"]);
});

it.each([{ ids: [] }, { ids: ["grace"] }])("shows the empty hint when no assigned agents are visible: $ids", async ({ ids }) => {
  await fixture(ids, ids);
  await openProject();
  expect(assigned().getByText(S.projects.assigned.empty)).toBeTruthy();
  expect(assigned().queryByRole("listitem")).toBeNull();
  expect(addButton().disabled).toBe(false);
});

it("shows a loading hint until the agent library resolves, then displays its rows", async () => {
  const { bridge } = await fixture(["ada"]);
  const paused = deferred();
  const list = bridge.list.getMockImplementation()!;
  bridge.list.mockImplementationOnce(async () => { await paused.promise; return list(); });
  history.replaceState(null, "", projectPath("app"));
  render(createElement(App));
  await main().findByRole("heading", { name: "App", level: 1 });
  expect(assigned().getByText(S.projects.assigned.loading)).toBeTruthy();
  expect(assigned().queryByText(S.projects.assigned.empty)).toBeNull();
  expect(assigned().queryByRole("listitem")).toBeNull();
  expect(assigned().queryByRole("button", { name: S.projects.assigned.add })).toBeNull();
  await act(async () => paused.resolve());
  await assigned().findByRole("link", { name: "Ada" });
  expect(assigned().queryByText(S.projects.assigned.loading)).toBeNull();
});

it("shows an agent load error without rows or an Add button", async () => {
  const { bridge } = await fixture(["ada"]);
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  await openProject();
  expect(assigned().getByRole("alert").textContent).toBe(S.projects.assigned.loadError);
  expect(assigned().queryByRole("listitem")).toBeNull();
  expect(assigned().queryByRole("button", { name: S.projects.assigned.add })).toBeNull();
  expect(assigned().queryByText(S.projects.assigned.empty)).toBeNull();
});

it.each(["all assigned", "empty library"])("disables Add with the correct hint for %s", async (kind) => {
  if (kind === "all assigned") await fixture(["ada", "grace", "lin"]);
  else await installFakeBridge([], [{ type: "other", name: "App" }]);
  const user = await openProject();
  expect(addButton().disabled).toBe(true);
  expect(assigned().getByText(kind === "all assigned" ? S.projects.assigned.allAssigned : S.projects.assigned.libraryEmpty)).toBeTruthy();
  expect(assigned().queryByText(kind === "all assigned" ? S.projects.assigned.libraryEmpty : S.projects.assigned.allAssigned)).toBeNull();
  await user.click(addButton());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes an agent immediately and updates its profile assignment note", async () => {
  const { bridge } = await fixture(["ada"]);
  const user = await openProject();
  await user.click(removeButton("Ada"));
  await assigned().findByText(S.projects.assigned.empty);
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", []);
  expect((await bridge.projectStore.list())[0].agents).toEqual([]);
  await user.click(screen.getByRole("heading", { name: "Ada", level: 3 }).closest("a")!);
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect(assignedProjects().getByText(S.profile.assignmentNote)).toBeTruthy();
  expect(assignedProjects().queryByRole("link")).toBeNull();
});

it.each(["add", "remove"])("disables Add and Remove while an assignment %s is saving", async (operation) => {
  const { bridge } = await fixture(["ada"]);
  const paused = deferred();
  const save = bridge.projects.setAgents.getMockImplementation()!;
  bridge.projects.setAgents.mockImplementationOnce(async (id, ids) => { await paused.promise; return save(id, ids); });
  const user = await openProject();
  if (operation === "add") await chooseAgent(user, "Grace");
  else await user.dblClick(removeButton("Ada"));
  expect(addButton().disabled).toBe(true);
  expect(removeButton("Ada").disabled).toBe(true);
  expect(assigned().getAllByRole("link").map((link) => link.textContent)).toEqual(["Ada"]);
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(addButton());
  await user.click(removeButton("Ada"));
  expect(bridge.projects.setAgents).toHaveBeenCalledOnce();
  await act(async () => paused.resolve());
  await waitFor(() => expect(addButton().disabled).toBe(false));
  expect(assigned().queryAllByRole("link").map((link) => link.textContent)).toEqual(operation === "add" ? ["Ada", "Grace"] : []);
});

it.each([
  { operation: "add", code: "invalid" }, { operation: "add", code: "storage" },
  { operation: "remove", code: "invalid" }, { operation: "remove", code: "storage" },
] as const)("keeps the list on $operation $code failure and allows retry", async ({ operation, code }) => {
  const { bridge, project } = await fixture(["ada"]);
  bridge.projects.setAgents.mockResolvedValueOnce({ ok: false, code });
  const user = await openProject();
  const save = async () => operation === "add" ? chooseAgent(user, "Grace") : user.click(removeButton("Ada"));
  await save();
  expect((await assigned().findByRole("alert")).textContent).toBe(code === "invalid" ? S.projects.assigned.invalidError : S.projects.assigned.saveError);
  expect(assigned().getAllByRole("link").map((link) => link.textContent)).toEqual(["Ada"]);
  expect(await bridge.projectStore.list()).toEqual([project]);
  expect(addButton().disabled).toBe(false);
  expect(removeButton("Ada").disabled).toBe(false);
  await save();
  await waitFor(() => expect(assigned().queryAllByRole("link").map((link) => link.textContent)).toEqual(operation === "add" ? ["Ada", "Grace"] : []));
  expect(assigned().queryByRole("alert")).toBeNull();
  expect(bridge.projects.setAgents).toHaveBeenCalledTimes(2);
});

it("closes the picker without saving when cancelled", async () => {
  const { bridge } = await fixture();
  const user = await openProject();
  await user.click(addButton());
  await screen.findByRole("dialog", { name: S.projects.assigned.dialogTitle });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.setAgents).not.toHaveBeenCalled();
});

it("preserves new and hidden assignments when the project is edited afterward", async () => {
  const { bridge } = await fixture(["grace"], ["grace"]);
  const user = await openProject();
  await chooseAgent(user, "Ada");
  await assigned().findByRole("link", { name: "Ada" });
  await user.click(main().getByRole("link", { name: S.common.edit }));
  await main().findByRole("heading", { name: S.projects.detail.editTitle, level: 1 });
  await user.clear(textbox(S.projects.fields.name));
  await user.type(textbox(S.projects.fields.name), "Renamed app");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Renamed app", level: 1 });
  expect(assigned().getByRole("link", { name: "Ada" })).toBeTruthy();
  expect(bridge.projects.update.mock.calls[0][1]).not.toHaveProperty("agents");
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace", "ada"]);
  await user.click(assigned().getByRole("link", { name: "Ada" }));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect(assignedProjects().getByRole("link", { name: "Renamed app" }).getAttribute("href")).toBe(projectPath("app"));
  expect(bridge.projects.list).toHaveBeenCalledOnce();
});

it("lists only assigned projects on the agent profile in the sidebar order and follows their links", async () => {
  const bridge = await installFakeBridge(agents);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
  const z = await bridge.projectStore.create({ type: "code", name: "Zebra" });
  const a = await bridge.projectStore.create({ type: "other", name: "Apple" });
  const unrelated = await bridge.projectStore.create({ type: "other", name: "Unrelated" });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await bridge.projectStore.create({ type: "writing", name: "First" });
  for (const project of [z, a, first]) await bridge.projectStore.setAgents(project.id, ["ada"]);
  await bridge.projectStore.setAgents(unrelated.id, ["grace"]);
  vi.useRealTimers();
  history.replaceState(null, "", agentPath("ada"));
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  await assignedProjects().findByRole("link", { name: "First" });
  const links = assignedProjects().getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["First", "Apple", "Zebra"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([first, a, z].map((project) => projectPath(project.id)));
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
  await user.click(links[1]);
  await main().findByRole("heading", { name: "Apple", level: 1 });
  expect(assigned().getByRole("link", { name: "Ada" })).toBeTruthy();
  expect(bridge.projects.list).toHaveBeenCalledOnce();
});

it("shows the existing note when the agent has no assigned projects", async () => {
  await fixture(["grace"]);
  history.replaceState(null, "", agentPath("ada"));
  render(createElement(App));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  await assignedProjects().findByText(S.profile.assignmentNote);
  expect(assignedProjects().queryByRole("link")).toBeNull();
});

it("shows a loading hint on the agent profile while projects load", async () => {
  const { bridge } = await fixture(["ada"]);
  const paused = deferred();
  const list = bridge.projects.list.getMockImplementation()!;
  bridge.projects.list.mockImplementationOnce(async () => { await paused.promise; return list(); });
  history.replaceState(null, "", agentPath("ada"));
  render(createElement(App));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect(assignedProjects().getByText(S.profile.assignmentsLoading)).toBeTruthy();
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
  expect(assignedProjects().queryByRole("link")).toBeNull();
  await act(async () => paused.resolve());
  await assignedProjects().findByRole("link", { name: "App" });
  expect(assignedProjects().queryByText(S.profile.assignmentsLoading)).toBeNull();
});

it("shows a project load error on the agent profile without the empty note", async () => {
  const { bridge } = await fixture(["ada"]);
  bridge.projects.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", agentPath("ada"));
  render(createElement(App));
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect((await assignedProjects().findByRole("alert")).textContent).toBe(S.profile.assignmentsLoadError);
  expect(assignedProjects().queryByRole("link")).toBeNull();
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
});
