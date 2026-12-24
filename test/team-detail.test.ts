// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_TEAM_ROUTE, agentPath, teamPath } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import type { TeamInput } from "../src/teams/team.js";
import { deferred, draft, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge, openProfile, select, textbox } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const library = [savedAgent(), savedAgent({ ...draft("Grace"), id: "grace" }), savedAgent({ ...draft("Lin"), id: "lin" })];
const sample: TeamInput = {
  name: "Builders", type: "code", description: "Build together\nReview changes",
  members: [{ agentSlug: "grace", roleLabel: "Reviewer" }, { agentSlug: "ada", roleLabel: "Lead Dev" }],
};
const main = () => within(screen.getByRole("main"));
const memberRows = () => within(main().getByRole("region", { name: S.teams.members })).getAllByRole("listitem");
const editRow = (name: string) => within(main().getByRole("heading", { name, level: 3 }).closest("li")!);

async function openTeam(input = sample, deletedAgent?: string) {
  const bridge = await installFakeBridge(library, [], [input]);
  const team = (await bridge.teamStore.list())[0];
  if (deletedAgent) await bridge.store.delete(deletedAgent);
  const user = await openProfile(input.name);
  return { bridge, team, user };
}

async function openEdit(deletedAgent?: string) {
  const result = await openTeam(sample, deletedAgent);
  await result.user.click(main().getByRole("link", { name: S.common.edit }));
  await main().findByRole("heading", { name: S.teams.detail.editTitle, level: 1 });
  return result;
}

it("opens a sidebar team with its active state, metadata, ordered members, agent links and actions", async () => {
  const { bridge, team, user } = await openTeam();
  expect(location.hash).toBe(teamPath(team.id));
  expect(main().getByRole("heading", { name: team.name, level: 1 })).toBeTruthy();
  expect(main().getByText(S.types.code)).toBeTruthy();
  const sidebarLink = within(screen.getByRole("complementary")).getByRole("link", { name: /Builders/ });
  expect(sidebarLink.getAttribute("href")).toBe(teamPath(team.id));
  expect(sidebarLink.getAttribute("aria-current")).toBe("page");
  const description = main().getByRole("region", { name: S.common.description }).querySelector(".profile-text");
  expect(description?.textContent).toBe(sample.description);
  const rows = memberRows();
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByRole("link", { name: "Grace" }).getAttribute("href")).toBe(agentPath("grace"));
  expect(within(rows[0]).getByText("Reviewer")).toBeTruthy();
  expect(within(rows[1]).getByRole("link", { name: "Ada" }).getAttribute("href")).toBe(agentPath("ada"));
  expect(within(rows[1]).getByText("Lead Dev")).toBeTruthy();
  expect(main().getByRole("region", { name: S.teams.members }).classList.contains("profile-wide")).toBe(true);
  const time = screen.getByRole("main").querySelector("time");
  expect(time?.getAttribute("datetime")).toBe(team.createdAt);
  expect(time?.textContent).toBe(new Date(team.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" }));
  expect(main().getByRole("link", { name: S.common.edit }).getAttribute("href")).toBe(teamPath(team.id, true));
  expect(main().getByRole("button", { name: S.common.delete }).getAttribute("data-variant")).toBe("destructive");
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  await user.click(within(rows[0]).getByRole("link", { name: "Grace" }));
  await main().findByRole("heading", { name: "Grace", level: 1 });
  expect(location.hash).toBe(agentPath("grace"));
});

it("shows a muted deleted member without a link, retaining its role and position", async () => {
  await openTeam(sample, "grace");
  const rows = memberRows();
  const deleted = within(rows[0]).getByText(S.teams.detail.deleted);
  expect(deleted.classList.contains("hint")).toBe(true);
  expect(within(rows[0]).queryByRole("link")).toBeNull();
  expect(within(rows[0]).getByText("Reviewer")).toBeTruthy();
  expect(within(rows[1]).getByRole("link", { name: "Ada" })).toBeTruthy();
});

it("nests the member name and role heading inside each tool row", async () => {
  await openTeam(sample, "grace");
  const names = [S.teams.detail.deleted, "Ada"];
  for (const [index, row] of memberRows().entries()) {
    expect(row.classList.contains("tool-row")).toBe(true);
    expect(row.classList.contains("profile-tool-heading")).toBe(false);
    const heading = row.querySelector(":scope > .profile-tool-heading");
    expect(heading).not.toBeNull();
    expect(within(row).getByText(names[index]).parentElement).toBe(heading);
    expect(within(row).getByText(sample.members[index].roleLabel).parentElement).toBe(heading);
  }
});

it.each([false, true])("shows muted slugs while agents load without flashing deleted names (editing: %s)", async (editing) => {
  const bridge = await installFakeBridge(library, [], [sample]);
  const paused = deferred();
  const list = bridge.list.getMockImplementation()!;
  bridge.list.mockImplementationOnce(async () => { await paused.promise; return list(); });
  history.replaceState(null, "", teamPath("builders", editing));
  render(createElement(App));
  await main().findByRole("heading", { name: editing ? S.teams.detail.editTitle : sample.name, level: 1 });
  for (const { agentSlug, roleLabel } of sample.members) {
    expect(main().getByText(agentSlug).classList.contains("hint")).toBe(true);
    expect(editing ? main().getByDisplayValue(roleLabel) : main().getByText(roleLabel)).toBeTruthy();
  }
  expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
  expect(main().queryByRole("link", { name: "Grace" })).toBeNull();
  await act(async () => paused.resolve());
  await main().findByRole(editing ? "heading" : "link", { name: "Grace" });
  expect(main().queryByText("grace")).toBeNull();
  expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
});

it.each([false, true])("keeps slugs and reports an agent load failure without marking members deleted (editing: %s)", async (editing) => {
  const bridge = await installFakeBridge(library, [], [sample]);
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", teamPath("builders", editing));
  render(createElement(App));
  await main().findByRole("heading", { name: editing ? S.teams.detail.editTitle : sample.name, level: 1 });
  expect((await main().findByRole("alert")).textContent).toBe(S.library.loadError);
  expect(main().getAllByText(S.library.loadError)).toHaveLength(1);
  expect(main().getByText("grace")).toBeTruthy();
  expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
});

it("explains missing agent names once inside the detail members card after a load failure", async () => {
  const bridge = await installFakeBridge(library, [], [sample]);
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", teamPath("builders"));
  render(createElement(App));
  const members = within(await main().findByRole("region", { name: S.teams.members }));
  expect(members.getAllByText(S.teams.detail.namesLoadError)).toHaveLength(1);
  expect(members.getByText("grace").classList.contains("hint")).toBe(true);
  expect(members.queryByText(S.teams.detail.deleted)).toBeNull();
});

it.each([false, true])("shows the agent load-error banner once for an unknown team (editing: %s)", async (editing) => {
  const bridge = await installFakeBridge();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", teamPath("missing", editing));
  render(createElement(App));
  await main().findByText(S.teams.detail.notFound);
  expect(main().getAllByRole("alert").map((alert) => alert.textContent)).toEqual([S.library.loadError]);
  expect(main().queryByText(S.teams.detail.namesLoadError)).toBeNull();
});

it("keeps the agent load error visible when a created team's edit route cannot load the team list", async () => {
  const bridge = await installFakeBridge();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", NEW_TEAM_ROUTE);
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByText(S.library.loadError);
  await user.selectOptions(select(S.teams.type), "other");
  await user.type(textbox(S.projects.fields.name), "Created");
  await user.click(main().getByRole("button", { name: S.teams.save }));
  await screen.findByRole("heading", { name: "Created", level: 3 });
  await act(async () => { location.hash = teamPath("created", true); });
  await main().findByText(S.teams.loadError);
  expect(main().getAllByText(S.library.loadError)).toHaveLength(1);
  expect(main().queryByRole("heading", { name: S.teams.detail.editTitle, level: 1 })).toBeNull();
});

it("omits a blank description, shows the no-members hint and follows the breadcrumb home", async () => {
  const { user } = await openTeam({ ...sample, description: " \n ", members: [] });
  expect(main().queryByRole("region", { name: S.common.description })).toBeNull();
  expect(main().getByText(S.teams.detail.empty)).toBeTruthy();
  expect(main().queryByRole("listitem")).toBeNull();
  const breadcrumb = within(main().getByRole("navigation", { name: S.profile.breadcrumb }));
  expect(breadcrumb.getByText(sample.name)).toBeTruthy();
  await user.click(breadcrumb.getByRole("link", { name: S.common.home }));
  await main().findByText(S.teams.saved);
  expect(location.hash).toBe("#/");
  expect(screen.getByRole("link", { name: /Builders/ }).getAttribute("aria-current")).toBeNull();
});

it.each([false, true])("waits for the team list on direct routes (editing: %s)", async (editing) => {
  const bridge = await installFakeBridge(library, [], [sample]);
  const paused = deferred();
  const list = bridge.teams.list.getMockImplementation()!;
  bridge.teams.list.mockImplementationOnce(async () => { await paused.promise; return list(); });
  history.replaceState(null, "", teamPath("builders", editing));
  render(createElement(App));
  expect(main().getByText(S.teams.detail.loading)).toBeTruthy();
  expect(main().queryByText(S.teams.detail.notFound)).toBeNull();
  await act(async () => paused.resolve());
  await main().findByRole("heading", { name: editing ? S.teams.detail.editTitle : sample.name, level: 1 });
  expect(main().queryByText(S.teams.detail.loading)).toBeNull();
});

it.each([false, true])("shows a team load error with a home link (editing: %s)", async (editing) => {
  const bridge = await installFakeBridge();
  bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", teamPath("builders", editing));
  render(createElement(App));
  expect((await main().findByRole("alert")).textContent).toBe(S.teams.loadError);
  expect(main().getAllByText(S.teams.loadError)).toHaveLength(1);
  expect(main().queryByText(S.teams.detail.notFound)).toBeNull();
  expect(main().queryByText(S.teams.detail.loading)).toBeNull();
  expect(main().getByRole("link", { name: S.common.home })).toBeTruthy();
});

it.each(["#/team/missing", "#/team/missing/edit", "#/team/UPPER", "#/team/two--parts", "#/team/",
  "#/team", "#/team/%2F", "#/team/builders/extra", "#/team/builders/extra/edit"])("shows not-found for %s", async (route) => {
  await installFakeBridge(library, [], [sample]);
  const user = userEvent.setup();
  history.replaceState(null, "", route);
  render(createElement(App));
  await main().findByText(S.teams.detail.notFound);
  expect(main().queryByRole("link", { name: S.common.edit })).toBeNull();
  expect(main().queryByRole("button", { name: S.common.delete })).toBeNull();
  await user.click(main().getByRole("link", { name: S.common.home }));
  await main().findByText(S.teams.saved);
  expect(location.hash).toBe("#/");
});

it("pre-fills and edits all team fields, updating the detail page and sidebar without reloading", async () => {
  const { bridge, team, user } = await openEdit();
  expect(location.hash).toBe(teamPath(team.id, true));
  expect(textbox(S.projects.fields.name).value).toBe(sample.name);
  expect(textbox(S.common.description).value).toBe(sample.description);
  expect(select(S.teams.type).value).toBe(sample.type);
  expect(main().getAllByRole("textbox", { name: S.teams.roleLabel }).map((input) => (input as HTMLInputElement).value))
    .toEqual(["Reviewer", "Lead Dev"]);
  expect(screen.getByRole("link", { name: /Builders/ }).getAttribute("aria-current")).toBe("page");
  await user.clear(textbox(S.projects.fields.name));
  await user.type(textbox(S.projects.fields.name), "  Researchers  ");
  await user.selectOptions(select(S.teams.type), "research");
  await user.clear(textbox(S.common.description));
  await user.type(textbox(S.common.description), "New description");
  await user.clear(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }));
  await user.type(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "  Researcher  ");
  await user.click(editRow("Ada").getByRole("button", { name: S.common.remove }));
  await user.selectOptions(select(S.teams.agent), "lin");
  await user.click(main().getByRole("button", { name: S.teams.add }));
  await user.type(editRow("Lin").getByRole("textbox", { name: S.teams.roleLabel }), "Writer");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Researchers", level: 1 });
  expect(location.hash).toBe(teamPath(team.id));
  expect(main().getByText(S.types.research)).toBeTruthy();
  expect(main().getByText("New description")).toBeTruthy();
  expect(memberRows().map((row) => row.textContent)).toEqual(["GraceResearcher", "LinWriter"]);
  const sidebarLink = within(screen.getByRole("complementary")).getByRole("link", { name: /Researchers/ });
  expect(sidebarLink.getAttribute("href")).toBe(teamPath(team.id));
  expect(within(sidebarLink).getByText(S.types.research)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).toHaveBeenCalledExactlyOnceWith(team.id, {
    name: "Researchers", type: "research", description: "New description", leadAgentId: "grace",
    members: [{ agentSlug: "grace", roleLabel: "Researcher" }, { agentSlug: "lin", roleLabel: "Writer" }],
  });
  expect(bridge.teams.create).not.toHaveBeenCalled();
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  expect(await bridge.teamStore.list()).toEqual([expect.objectContaining({ id: team.id, name: "Researchers", createdAt: team.createdAt })]);
});

it.each([false, true])("edits a deleted member row and can save with or without it (remove: %s)", async (remove) => {
  const { bridge, team, user } = await openEdit("grace");
  const row = editRow(S.teams.detail.deleted);
  expect((row.getByRole("textbox", { name: S.teams.roleLabel }) as HTMLInputElement).value).toBe("Reviewer");
  if (remove) await user.click(row.getByRole("button", { name: S.common.remove }));
  await user.type(textbox(S.projects.fields.name), " renamed");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Builders renamed", level: 1 });
  expect(location.hash).toBe(teamPath(team.id));
  expect(memberRows()).toHaveLength(remove ? 1 : 2);
  expect(!!main().queryByText(S.teams.detail.deleted)).toBe(!remove);
  expect((await bridge.teamStore.list())[0].members).toEqual(remove ? [sample.members[1]] : sample.members);
});

it("cancels changed edits back to the saved team", async () => {
  const { bridge, team, user } = await openEdit();
  await user.type(textbox(S.projects.fields.name), " changed");
  await user.click(main().getByRole("button", { name: S.builder.cancel }));
  await main().findByRole("heading", { name: sample.name, level: 1 });
  expect(location.hash).toBe(teamPath(team.id));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).not.toHaveBeenCalled();
});

it.each(["untouched", "restored", "whitespace"])("leaves an %s edit without prompting", async (kind) => {
  const { user, bridge } = await openEdit();
  if (kind === "whitespace") {
    await user.type(textbox(S.projects.fields.name), "  ");
    await user.type(textbox(S.common.description), "  {Enter}  ");
    for (const role of main().getAllByRole("textbox", { name: S.teams.roleLabel })) await user.type(role, "  ");
  }
  if (kind === "restored") {
    await user.type(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "x");
    await user.keyboard("{Backspace}");
    await user.selectOptions(select(S.teams.type), "writing");
    await user.selectOptions(select(S.teams.type), "code");
    await user.selectOptions(select(S.teams.agent), "lin");
    await user.click(main().getByRole("button", { name: S.teams.add }));
    await user.click(editRow("Lin").getByRole("button", { name: S.common.remove }));
  }
  await user.click(screen.getByRole("link", { name: S.nav.teams }));
  await main().findByText(S.teams.saved);
  expect(location.hash).toBe("#/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).not.toHaveBeenCalled();
});

it.each(["name", "type", "description", "add", "remove", "role", "order"])("prompts before leaving after changing %s", async (kind) => {
  const { user, team, bridge } = await openEdit();
  if (kind === "name") await user.type(textbox(S.projects.fields.name), " changed");
  if (kind === "type") await user.selectOptions(select(S.teams.type), "writing");
  if (kind === "description") await user.clear(textbox(S.common.description));
  if (kind === "add") {
    await user.selectOptions(select(S.teams.agent), "lin");
    await user.click(main().getByRole("button", { name: S.teams.add }));
  }
  if (kind === "remove") await user.click(editRow("Grace").getByRole("button", { name: S.common.remove }));
  if (kind === "role") await user.type(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }), " changed");
  if (kind === "order") {
    await user.click(editRow("Grace").getByRole("button", { name: S.common.remove }));
    await user.selectOptions(select(S.teams.agent), "grace");
    await user.click(main().getByRole("button", { name: S.teams.add }));
    await user.type(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "Reviewer");
  }
  await user.click(screen.getByRole("link", { name: S.nav.teams }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.stay }));
  expect(location.hash).toBe(teamPath(team.id, true));
  await user.click(screen.getByRole("link", { name: /Builders/ }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  await main().findByRole("heading", { name: sample.name, level: 1 });
  expect(bridge.teams.update).not.toHaveBeenCalled();
});

it.each(["invalid", "storage"] as const)("keeps edits after an update %s error and allows retry", async (code) => {
  const { bridge, team, user } = await openEdit();
  bridge.teams.update.mockResolvedValueOnce({ ok: false, code });
  await user.type(textbox(S.projects.fields.name), " changed");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  expect((await main().findByRole("alert")).textContent).toBe(code === "invalid" ? S.teams.invalidError : S.teams.saveError);
  expect(location.hash).toBe(teamPath(team.id, true));
  expect(textbox(S.projects.fields.name).value).toBe("Builders changed");
  expect(await bridge.teamStore.list()).toEqual([team]);
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Builders changed", level: 1 });
  expect(bridge.teams.update).toHaveBeenCalledTimes(2);
});

it("confirms deletion, removes the sidebar team and goes home while retaining its agents", async () => {
  const { bridge, team, user } = await openTeam();
  await user.click(main().getByRole("button", { name: S.common.delete }));
  let dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  expect(dialog.getByText(S.teams.detail.deleteDescription)).toBeTruthy();
  expect(dialog.getByText(team.name)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(bridge.teams.delete).not.toHaveBeenCalled();
  expect(location.hash).toBe(teamPath(team.id));
  await user.click(main().getByRole("button", { name: S.common.delete }));
  dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.common.delete }));
  await screen.findByText(S.home.noTeams);
  expect(location.hash).toBe("#/");
  expect(screen.queryByRole("link", { name: /Builders/ })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.delete).toHaveBeenCalledExactlyOnceWith(team.id);
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  expect(await bridge.teamStore.list()).toEqual([]);
  expect((await bridge.store.list()).map((agent) => agent.id)).toEqual(["ada", "grace", "lin"]);
  expect(within(screen.getByRole("complementary")).getByRole("link", { name: /Grace/ })).toBeTruthy();
});

it("goes home and removes the sidebar entry when the team was already deleted", async () => {
  const { bridge, team, user } = await openTeam();
  await bridge.teamStore.delete(team.id);
  await user.click(main().getByRole("button", { name: S.common.delete }));
  const dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.common.delete }));
  await screen.findByText(S.home.noTeams);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("link", { name: /Builders/ })).toBeNull();
  expect(location.hash).toBe("#/");
});

it("keeps a failed delete dialog open with an error and allows retry", async () => {
  const { bridge, team, user } = await openTeam();
  bridge.teams.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(main().getByRole("button", { name: S.common.delete }));
  const dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.common.delete }));
  expect((await dialog.findByRole("alert")).textContent).toBe(S.teams.detail.deleteError);
  expect(location.hash).toBe(teamPath(team.id));
  expect(await bridge.teamStore.list()).toEqual([team]);
  await user.click(dialog.getByRole("button", { name: S.common.delete }));
  await screen.findByText(S.home.noTeams);
  expect(bridge.teams.delete).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("defaults the lead to the first member and saves a different choice", async () => {
  const { bridge, user } = await openEdit();
  const lead = main().getByRole("combobox", { name: S.teams.lead }) as HTMLSelectElement;
  expect(lead.value).toBe("grace");
  await user.selectOptions(lead, "ada");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await vi.waitFor(() => expect(bridge.teams.update).toHaveBeenCalled());
  expect((await bridge.teamStore.list())[0].leadAgentId).toBe("ada");
});

it("disables an empty task and notices missing and solo members", async () => {
  const { user } = await openTeam(sample, "grace");
  expect(main().getByText(S.teams.missing("grace"))).toBeTruthy();
  expect(main().getByText(S.teams.alone)).toBeTruthy();
  const start = main().getByRole("button", { name: S.teams.start }) as HTMLButtonElement;
  expect(start.disabled).toBe(true);
  await user.type(main().getByRole("textbox", { name: S.teams.taskTitle }), "  ");
  expect(start.disabled).toBe(true);
  await user.type(main().getByRole("textbox", { name: S.teams.taskTitle }), "Task");
  expect(start.disabled).toBe(false);
});
