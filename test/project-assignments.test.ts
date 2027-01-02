// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi, type Mock } from "vitest";
import { S } from "../src/strings.js";
import { MAX_PROJECT_AGENTS } from "../src/projects/project.js";
import { App } from "../ui/src/App";
import { NEW_PROJECT_ROUTE, agentPath, projectPath } from "../ui/src/lib/hash-router";
import { deferred, savedAgent, identity } from "./agent-fixtures.js";
import { installFakeBridge, openFromList, textbox } from "./fake-bridge.js";

const agents = [
  savedAgent({ identity: identity({ name: "Ada", role: "Builder", color: "blue" }) }),
  savedAgent({ identity: identity({ name: "Grace", role: "Reviewer", color: "violet" }) }),
  savedAgent({ identity: identity({ name: "Lin", role: "Writer", color: "green" }) }),
];
const main = () => within(screen.getByRole("main"));
const assigned = () => within(main().getByRole("region", { name: S.projects.assigned.title }));
const assignedProjects = () => within(main().getByRole("region", { name: S.profile.assignedTo }));
const addButton = () =>
  assigned().getByRole("button", { name: S.projects.assigned.add }) as HTMLButtonElement;
const menuButton = (name: string) =>
  assigned().getByRole("button", { name: S.library.actions(name) }) as HTMLButtonElement;
async function removeAgent(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(menuButton(name));
  await user.click(await screen.findByRole("menuitem", { name: S.projects.assigned.remove }));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

async function fixture(ids: string[] = [], deleted: string[] = [], library = agents) {
  const bridge = await installFakeBridge(library, [
    { type: "code", name: "App", description: "Project notes" },
  ]);
  const project = await bridge.projectStore.setAgents("app", ids);
  for (const id of deleted) await bridge.store.delete(id);
  return { bridge, project };
}

async function openProject({ waitForAgents = true } = {}) {
  history.replaceState(null, "", projectPath("app"));
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByRole("heading", { name: "App", level: 1 });
  if (waitForAgents)
    await waitFor(() => expect(assigned().queryByText(S.library.loading)).toBeNull());
  return user;
}

async function openAgent(id: string) {
  history.replaceState(null, "", agentPath(id));
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByRole("heading", { level: 1 });
  return user;
}

function pauseNext<Args extends unknown[], Result>(mock: Mock<(...args: Args) => Promise<Result>>) {
  const paused = deferred();
  const implementation = mock.getMockImplementation()!;
  mock.mockImplementationOnce(async (...args) => {
    await paused.promise;
    return implementation(...args);
  });
  return paused;
}

async function remountProject(user: ReturnType<typeof userEvent.setup>) {
  await user.click(main().getByRole("link", { name: S.projects.detail.editTitle }));
  await main().findByRole("heading", { name: S.projects.detail.editTitle, level: 1 });
  await user.click(main().getByRole("button", { name: S.builder.cancel }));
  await main().findByRole("heading", { name: "App", level: 1 });
}

async function chooseAgent(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(addButton());
  const dialog = within(
    await screen.findByRole("dialog", { name: S.projects.assigned.dialogTitle }),
  );
  await user.click(dialog.getByRole("button", { name: S.agentPicker.add(name) }));
}

it("lists assigned agents in saved order with colored icons, roles, profile links and a menu", async () => {
  await fixture(["grace", "ada"]);
  const user = await openProject();
  const region = main().getByRole("region", { name: S.projects.assigned.title });
  expect(within(region).getByText("Reviewer")).toBeTruthy();
  const rows = assigned().getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByRole("link").textContent)).toEqual(["Grace", "Ada"]);
  for (const [index, id, name, color] of [
    [0, "grace", "Grace", "violet"],
    [1, "ada", "Ada", "blue"],
  ] as const) {
    expect(within(rows[index]).getByRole("link", { name }).getAttribute("href")).toBe(
      agentPath(id),
    );
    expect(rows[index].querySelector(".agent-icon")?.getAttribute("data-color")).toBe(color);
    expect(rows[index].querySelector(".agent-icon")?.getAttribute("aria-hidden")).toBe("true");
    expect(menuButton(name).disabled).toBe(false);
  }
  await user.click(assigned().getByRole("link", { name: "Grace" }));
  await main().findByRole("heading", { name: "Grace", level: 1 });
  expect(assignedProjects().getByRole("link", { name: "App" }).getAttribute("href")).toBe(
    projectPath("app"),
  );
});

it("offers only unassigned agents and appends a choice without reloading either list", async () => {
  const { bridge } = await fixture(["grace"]);
  const user = await openProject();
  await user.click(addButton());
  const dialog = within(
    await screen.findByRole("dialog", { name: S.projects.assigned.dialogTitle }),
  );
  const rows = dialog.getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByRole("button").getAttribute("aria-label"))).toEqual([
    S.agentPicker.add("Ada"),
    S.agentPicker.add("Lin"),
  ]);
  expect(rows.map((row) => row.querySelector(".agent-icon")?.getAttribute("data-color"))).toEqual([
    "blue",
    "green",
  ]);
  expect(dialog.queryByRole("button", { name: S.agentPicker.add("Grace") })).toBeNull();
  await user.type(dialog.getByRole("searchbox", { name: S.library.search }), "build");
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  await user.click(dialog.getByRole("button", { name: S.agentPicker.add("Ada") }));
  await assigned().findByRole("link", { name: "Ada" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    assigned()
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Grace", "Ada"]);
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", ["grace", "ada"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace", "ada"]);
  expect(bridge.projects.list).toHaveBeenCalledOnce();
  expect(bridge.list).toHaveBeenCalledOnce();
});

it("silently skips deleted agents while preserving their ids during add and remove", async () => {
  const { bridge } = await fixture(["grace", "ada"], ["grace"]);
  const user = await openProject();
  expect(
    assigned()
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Ada"]);
  expect(assigned().queryByText("grace")).toBeNull();
  expect(assigned().queryByText(S.teams.detail.deleted)).toBeNull();
  expect(assigned().queryByRole("alert")).toBeNull();
  await chooseAgent(user, "Lin");
  await assigned().findByRole("link", { name: "Lin" });
  expect(bridge.projects.setAgents).toHaveBeenLastCalledWith("app", ["grace", "ada", "lin"]);
  await removeAgent(user, "Ada");
  await waitFor(() => expect(assigned().queryByRole("link", { name: "Ada" })).toBeNull());
  expect(bridge.projects.setAgents).toHaveBeenLastCalledWith("app", ["grace", "lin"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace", "lin"]);
});

it.each([{ ids: [] }, { ids: ["grace"] }])(
  "shows the empty hint when no assigned agents are visible: $ids",
  async ({ ids }) => {
    await fixture(ids, ids);
    await openProject();
    expect(assigned().getByText(S.projects.assigned.empty)).toBeTruthy();
    expect(assigned().queryByRole("listitem")).toBeNull();
    expect(addButton().disabled).toBe(false);
  },
);

it("shows a loading hint until the agent library resolves, then displays its rows", async () => {
  const { bridge } = await fixture(["ada"]);
  const paused = pauseNext(bridge.list);
  await openProject({ waitForAgents: false });
  expect(assigned().getByText(S.library.loading)).toBeTruthy();
  expect(assigned().queryByText(S.projects.assigned.empty)).toBeNull();
  expect(assigned().queryByRole("listitem")).toBeNull();
  expect(assigned().queryByRole("button", { name: S.projects.assigned.add })).toBeNull();
  await act(async () => paused.resolve());
  await assigned().findByRole("link", { name: "Ada" });
  expect(assigned().queryByText(S.library.loading)).toBeNull();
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

it.each(["failed", "loading"])(
  "keeps the agent load error visible when a created project's list is %s",
  async (state) => {
    const bridge = await installFakeBridge();
    bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
    const paused = pauseNext(bridge.projects.list);
    history.replaceState(null, "", NEW_PROJECT_ROUTE);
    const user = userEvent.setup();
    render(createElement(App));
    await main().findByText(S.library.loadError);
    if (state === "failed") await act(async () => paused.reject(new Error("List failed")));
    await user.click(main().getByRole("radio", { name: S.types.other }));
    await user.type(textbox(S.projects.fields.name), "Created");
    await user.click(main().getByRole("button", { name: S.projects.save }));
    await waitFor(() =>
      expect(location.hash).toBe(state === "failed" ? "#/projects" : "#/projects/created"),
    );
    if (state === "failed") await user.click(await main().findByRole("link", { name: /Created/ }));
    await main().findByText(state === "failed" ? S.projects.loadError : S.projects.detail.loading);
    expect(main().getAllByText(S.library.loadError)).toHaveLength(1);
    expect(main().queryByRole("region", { name: S.projects.assigned.title })).toBeNull();
    if (state === "loading") {
      await act(async () => paused.resolve());
      await main().findByRole("heading", { name: "Created", level: 1 });
      expect(
        main()
          .getAllByRole("alert")
          .map((alert) => alert.textContent),
      ).toEqual([S.projects.assigned.loadError]);
    }
  },
);

const limitAgents = Array.from({ length: MAX_PROJECT_AGENTS }, (_, i) =>
  savedAgent({ identity: identity({ name: `Agent ${i}`, role: "Builder" }) }),
);
const limitIds = limitAgents.map((_, i) => `agent-${i}`);
it.each([
  {
    kind: "all assigned",
    setup: () => fixture(["ada", "grace", "lin"]),
    hint: S.projects.assigned.allAssigned,
  },
  {
    kind: "empty library",
    setup: () => fixture([], [], []),
    hint: S.projects.assigned.libraryEmpty,
  },
  {
    kind: "cap reached with hidden ids",
    setup: () => fixture(limitIds, limitIds, [...agents, ...limitAgents]),
    hint: S.projects.assigned.limit,
  },
  {
    kind: "cap reached with an empty library",
    setup: () => fixture(limitIds, limitIds, limitAgents),
    hint: S.projects.assigned.limit,
  },
])("disables Add with the correct hint for $kind", async ({ setup, hint }) => {
  const { bridge } = await setup();
  const user = await openProject();
  expect(addButton().disabled).toBe(true);
  expect(assigned().getByText(hint)).toBeTruthy();
  for (const otherHint of [
    S.projects.assigned.allAssigned,
    S.projects.assigned.libraryEmpty,
    S.projects.assigned.limit,
  ].filter((text) => text !== hint)) {
    expect(assigned().queryByText(otherHint)).toBeNull();
  }
  await user.click(addButton());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.setAgents).not.toHaveBeenCalled();
});

it("removes an agent immediately and updates its profile assignment note", async () => {
  const { bridge } = await fixture(["ada"]);
  const user = await openProject();
  await removeAgent(user, "Ada");
  await assigned().findByText(S.projects.assigned.empty);
  await waitFor(() => expect(document.activeElement).toBe(addButton()));
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", []);
  expect((await bridge.projectStore.list())[0].agents).toEqual([]);
  await openFromList(user, S.nav.agents, "Ada");
  await main().findByRole("heading", { name: "Ada", level: 1 });
  expect(assignedProjects().getByText(S.profile.assignmentNote)).toBeTruthy();
  expect(assignedProjects().queryByRole("link")).toBeNull();
});

it("serializes removals across an Edit and Cancel remount without reassigning the first agent", async () => {
  const { bridge } = await fixture(["ada", "grace"]);
  const paused = pauseNext(bridge.projects.setAgents);
  const user = await openProject();
  await removeAgent(user, "Ada");
  await remountProject(user);
  await removeAgent(user, "Grace");
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", ["grace"]);
  await act(async () => paused.resolve());
  await assigned().findByText(S.projects.assigned.empty);
  expect(bridge.projects.setAgents.mock.calls).toEqual([
    ["app", ["grace"]],
    ["app", []],
  ]);
  expect((await bridge.projectStore.list())[0].agents).toEqual([]);
});

it("does not save an agent twice when Add is repeated after a remount", async () => {
  const { bridge } = await fixture();
  const paused = pauseNext(bridge.projects.setAgents);
  const user = await openProject();
  await chooseAgent(user, "Ada");
  await remountProject(user);
  await chooseAgent(user, "Ada");
  await act(async () => paused.resolve());
  await assigned().findByRole("link", { name: "Ada" });
  await waitFor(() => expect(addButton().disabled).toBe(false));
  expect(assigned().queryByRole("alert")).toBeNull();
  expect(bridge.projects.setAgents).toHaveBeenCalledExactlyOnceWith("app", ["ada"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["ada"]);
});

it("continues queued changes from the last successful save after a failure", async () => {
  const { bridge } = await fixture(["ada", "grace", "lin"]);
  const paused = pauseNext(bridge.projects.setAgents);
  bridge.projects.setAgents.mockResolvedValueOnce({ ok: false, code: "storage" });
  const user = await openProject();
  await removeAgent(user, "Ada");
  await remountProject(user);
  await removeAgent(user, "Grace");
  await remountProject(user);
  await removeAgent(user, "Lin");
  expect(bridge.projects.setAgents).toHaveBeenCalledOnce();
  await act(async () => paused.resolve());
  await waitFor(() => expect(addButton().disabled).toBe(false));
  expect(bridge.projects.setAgents.mock.calls).toEqual([
    ["app", ["grace", "lin"]],
    ["app", ["lin"]],
    ["app", ["grace"]],
  ]);
  expect(
    assigned()
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual(["Grace"]);
  expect((await bridge.projectStore.list())[0].agents).toEqual(["grace"]);
});

it("allows a different project's assignments to save while one project is paused", async () => {
  const { bridge } = await fixture(["ada"]);
  const other = await bridge.projectStore.create({ type: "other", name: "Other" });
  await bridge.projectStore.setAgents(other.id, ["grace"]);
  const paused = pauseNext(bridge.projects.setAgents);
  const user = await openProject();
  await removeAgent(user, "Ada");
  await openFromList(user, S.nav.projects, "Other");
  await main().findByRole("heading", { name: "Other", level: 1 });
  await removeAgent(user, "Grace");
  await assigned().findByText(S.projects.assigned.empty);
  expect(bridge.projects.setAgents.mock.calls).toEqual([
    ["app", []],
    ["other", []],
  ]);
  await act(async () => paused.resolve());
  expect((await bridge.projectStore.list()).every((project) => !project.agents.length)).toBe(true);
});

it.each(["add", "remove"])(
  "disables Add and Remove while an assignment %s is saving",
  async (operation) => {
    const { bridge } = await fixture(["ada"]);
    const paused = pauseNext(bridge.projects.setAgents);
    const user = await openProject();
    if (operation === "add") await chooseAgent(user, "Grace");
    else await removeAgent(user, "Ada");
    expect(addButton().disabled).toBe(true);
    expect(menuButton("Ada").disabled).toBe(true);
    expect(
      assigned()
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Ada"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(addButton());
    await user.click(menuButton("Ada"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(bridge.projects.setAgents).toHaveBeenCalledOnce();
    await act(async () => paused.resolve());
    await waitFor(() => expect(addButton().disabled).toBe(false));
    expect(
      assigned()
        .queryAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(operation === "add" ? ["Ada", "Grace"] : []);
  },
);

it.each([
  { operation: "add", code: "invalid" },
  { operation: "add", code: "storage" },
  { operation: "remove", code: "invalid" },
  { operation: "remove", code: "storage" },
] as const)(
  "keeps the list on $operation $code failure and allows retry",
  async ({ operation, code }) => {
    const { bridge, project } = await fixture(["ada"]);
    bridge.projects.setAgents.mockResolvedValueOnce({ ok: false, code });
    const user = await openProject();
    const save = async () =>
      operation === "add" ? chooseAgent(user, "Grace") : removeAgent(user, "Ada");
    await save();
    expect((await assigned().findByRole("alert")).textContent).toBe(
      code === "invalid" ? S.projects.assigned.invalidError : S.projects.assigned.saveError,
    );
    expect(
      assigned()
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Ada"]);
    expect(await bridge.projectStore.list()).toEqual([project]);
    expect(addButton().disabled).toBe(false);
    expect(menuButton("Ada").disabled).toBe(false);
    await save();
    await waitFor(() =>
      expect(
        assigned()
          .queryAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(operation === "add" ? ["Ada", "Grace"] : []),
    );
    expect(assigned().queryByRole("alert")).toBeNull();
    expect(bridge.projects.setAgents).toHaveBeenCalledTimes(2);
  },
);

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
  await user.click(main().getByRole("link", { name: S.projects.detail.editTitle }));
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
  expect(assignedProjects().getByRole("link", { name: "Renamed app" }).getAttribute("href")).toBe(
    projectPath("app"),
  );
  expect(bridge.projects.list).toHaveBeenCalledOnce();
});

it("lists only assigned projects on the agent profile in the library order and follows their links", async () => {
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
  const user = await openAgent("ada");
  await assignedProjects().findByRole("link", { name: "First" });
  const links = assignedProjects().getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["First", "Apple", "Zebra"]);
  expect(links.map((link) => link.getAttribute("href"))).toEqual(
    [first, a, z].map((project) => projectPath(project.id)),
  );
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
  await user.click(links[1]);
  await main().findByRole("heading", { name: "Apple", level: 1 });
  expect(assigned().getByRole("link", { name: "Ada" })).toBeTruthy();
  expect(bridge.projects.list).toHaveBeenCalledOnce();
});

it("shows the existing note when the agent has no assigned projects", async () => {
  await fixture(["grace"]);
  await openAgent("ada");
  await assignedProjects().findByText(S.profile.assignmentNote);
  expect(assignedProjects().queryByRole("link")).toBeNull();
});

it("shows a loading hint on the agent profile while projects load", async () => {
  const { bridge } = await fixture(["ada"]);
  const paused = pauseNext(bridge.projects.list);
  await openAgent("ada");
  expect(assignedProjects().getByText(S.profile.assignmentsLoading)).toBeTruthy();
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
  expect(assignedProjects().queryByRole("link")).toBeNull();
  await act(async () => paused.resolve());
  await assignedProjects().findByRole("link", { name: "App" });
  expect(assignedProjects().queryByText(S.profile.assignmentsLoading)).toBeNull();
});

it("shows the project load error once in the agent profile card without the global banner or empty note", async () => {
  const { bridge } = await fixture(["ada"]);
  bridge.projects.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  await openAgent("ada");
  const error = await assignedProjects().findByRole("alert");
  expect(error.textContent).toBe(S.profile.assignmentsLoadError);
  expect(main().getAllByRole("alert")).toEqual([error]);
  expect(main().queryByText(S.projects.loadError)).toBeNull();
  expect(assignedProjects().queryByRole("link")).toBeNull();
  expect(assignedProjects().queryByText(S.profile.assignmentNote)).toBeNull();
});
