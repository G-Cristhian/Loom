// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_TEAM_ROUTE, agentPath, teamPath } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import type { TeamInput } from "../src/teams/team.js";
import { deferred, draft, savedAgent, unsupportedAgent } from "./agent-fixtures.js";
import {
  GREETING,
  installFakeBridge,
  navLink,
  openProfile,
  select,
  textbox,
} from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const library = [
  savedAgent(),
  savedAgent({ ...draft("Grace"), id: "grace" }),
  savedAgent({ ...draft("Lin"), id: "lin" }),
];
const sample: TeamInput = {
  name: "Builders",
  type: "code",
  description: "Build together\nReview changes",
  members: [
    { agentSlug: "grace", roleLabel: "Reviewer" },
    { agentSlug: "ada", roleLabel: "Lead Dev" },
  ],
};
const main = () => within(screen.getByRole("main"));
const memberRows = () =>
  within(main().getByRole("region", { name: S.teams.members })).getAllByRole("listitem");
const badgeNames = () =>
  memberRows()
    .filter((row) => within(row).queryByText(S.teams.leadBadge))
    .map((row) => within(row).getByRole("heading", { level: 3 }).textContent);
const editRow = (name: string) =>
  within(main().getByRole("heading", { name, level: 3 }).closest("li")!);

async function chooseDelete(user: Awaited<ReturnType<typeof openProfile>>, name: string) {
  await user.click(main().getByRole("button", { name: S.library.actions(name) }));
  await user.click(await screen.findByRole("menuitem", { name: S.teams.detail.delete }));
}

async function openTeam(input = sample, deletedAgent?: string) {
  const bridge = await installFakeBridge(library, [], [input]);
  const team = (await bridge.teamStore.list())[0];
  if (deletedAgent) await bridge.store.delete(deletedAgent);
  const user = await openProfile(input.name, S.nav.teams);
  return { bridge, team, user };
}

async function openEdit(deletedAgent?: string) {
  const result = await openTeam(sample, deletedAgent);
  await result.user.click(main().getByRole("link", { name: S.teams.detail.editTitle }));
  await main().findByRole("heading", { name: S.teams.detail.editTitle, level: 1 });
  return result;
}

it("opens a team with its active section, metadata, ordered members, agent links and actions", async () => {
  const { bridge, team, user } = await openTeam();
  expect(location.hash).toBe(teamPath(team.id));
  expect(main().getByRole("heading", { name: team.name, level: 1 })).toBeTruthy();
  expect(main().getByText(S.types.code)).toBeTruthy();
  expect(navLink(S.nav.teams).getAttribute("aria-current")).toBe("page");
  const description = main()
    .getByRole("region", { name: S.common.description })
    .querySelector(".profile-text");
  expect(description?.textContent).toBe(sample.description);
  const rows = memberRows();
  expect(rows).toHaveLength(2);
  expect(
    within(rows[0])
      .getByRole("link", { name: S.teams.viewProfileOf("Grace") })
      .getAttribute("href"),
  ).toBe(agentPath("grace"));
  expect(within(rows[0]).getByText("Reviewer")).toBeTruthy();
  expect(
    within(rows[1])
      .getByRole("link", { name: S.teams.viewProfileOf("Ada") })
      .getAttribute("href"),
  ).toBe(agentPath("ada"));
  expect(within(rows[1]).getByText("Lead Dev")).toBeTruthy();
  expect(within(rows[0]).getByText(S.teams.leadBadge)).toBeTruthy();
  expect(within(rows[1]).queryByText(S.teams.leadBadge)).toBeNull();
  const time = screen.getByRole("main").querySelector("time");
  expect(time?.getAttribute("datetime")).toBe(team.createdAt);
  expect(time?.textContent).toBe(
    new Date(team.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" }),
  );
  expect(main().getByRole("link", { name: S.teams.detail.editTitle }).getAttribute("href")).toBe(
    teamPath(team.id, true),
  );
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  await user.click(within(rows[0]).getByRole("link", { name: S.teams.viewProfileOf("Grace") }));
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
  expect(within(rows[1]).getByRole("link", { name: S.teams.viewProfileOf("Ada") })).toBeTruthy();
});

it("marks the chosen lead and shows each agent's own role beside its team role", async () => {
  await openTeam({ ...sample, leadAgentId: "ada" });
  const rows = memberRows();
  expect(within(rows[0]).queryByText(S.teams.leadBadge)).toBeNull();
  expect(within(rows[1]).getByText(S.teams.leadBadge)).toBeTruthy();
  expect(within(rows[1]).getByText("Lead Dev")).toBeTruthy();
  expect(within(rows[1]).getByText(library[0].identity.role)).toBeTruthy();
});

it.each([false, true])(
  "shows muted slugs while agents load without flashing deleted names (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge(library, [], [sample]);
    const paused = deferred();
    const list = bridge.list.getMockImplementation()!;
    bridge.list.mockImplementationOnce(async () => {
      await paused.promise;
      return list();
    });
    history.replaceState(null, "", teamPath("builders", editing));
    render(createElement(App));
    await main().findByRole("heading", {
      name: editing ? S.teams.detail.editTitle : sample.name,
      level: 1,
    });
    for (const { agentSlug, roleLabel } of sample.members) {
      expect(main().getByText(agentSlug).classList.contains("hint")).toBe(true);
      expect(
        editing ? main().getByDisplayValue(roleLabel) : main().getByText(roleLabel),
      ).toBeTruthy();
    }
    expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
    expect(main().queryByRole("link", { name: S.teams.viewProfileOf("Grace") })).toBeNull();
    await act(async () => paused.resolve());
    await main().findByRole("heading", { name: "Grace" });
    expect(main().queryByText("grace")).toBeNull();
    expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
  },
);

it.each([false, true])(
  "keeps slugs and reports an agent load failure without marking members deleted (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge(library, [], [sample]);
    bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
    history.replaceState(null, "", teamPath("builders", editing));
    render(createElement(App));
    await main().findByRole("heading", {
      name: editing ? S.teams.detail.editTitle : sample.name,
      level: 1,
    });
    expect((await main().findByRole("alert")).textContent).toBe(S.library.loadError);
    expect(main().getAllByText(S.library.loadError)).toHaveLength(1);
    expect(main().getByText("grace")).toBeTruthy();
    expect(main().queryByText(S.teams.detail.deleted)).toBeNull();
  },
);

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

it.each([false, true])(
  "shows the agent load-error banner once for an unknown team (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge();
    bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
    history.replaceState(null, "", teamPath("missing", editing));
    render(createElement(App));
    await main().findByText(S.teams.detail.notFound);
    expect(
      main()
        .getAllByRole("alert")
        .map((alert) => alert.textContent),
    ).toEqual([S.library.loadError]);
    expect(main().queryByText(S.teams.detail.namesLoadError)).toBeNull();
  },
);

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
  await main().findByRole("link", { name: /Created/ });
  expect(location.hash).toBe("#/teams");
  await act(async () => {
    location.hash = teamPath("created", true);
  });
  await main().findByText(S.teams.loadError);
  expect(main().getAllByText(S.library.loadError)).toHaveLength(1);
  expect(main().queryByRole("heading", { name: S.teams.detail.editTitle, level: 1 })).toBeNull();
});

it("omits a blank description, shows the no-members hint and follows the breadcrumb to the list", async () => {
  const { user } = await openTeam({ ...sample, description: " \n ", members: [] });
  expect(main().queryByRole("region", { name: S.common.description })).toBeNull();
  expect(main().getByText(S.teams.detail.empty)).toBeTruthy();
  expect(main().queryByRole("listitem")).toBeNull();
  const breadcrumb = within(main().getByRole("navigation", { name: S.profile.breadcrumb }));
  expect(breadcrumb.getByText(sample.name)).toBeTruthy();
  await user.click(breadcrumb.getByRole("link", { name: S.nav.teams }));
  await screen.findByRole("heading", { name: S.nav.teams, level: 1 });
  expect(location.hash).toBe("#/teams");
  expect(navLink(S.nav.teams).getAttribute("aria-current")).toBe("page");
});

it.each([false, true])(
  "waits for the team list on direct routes (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge(library, [], [sample]);
    const paused = deferred();
    const list = bridge.teams.list.getMockImplementation()!;
    bridge.teams.list.mockImplementationOnce(async () => {
      await paused.promise;
      return list();
    });
    history.replaceState(null, "", teamPath("builders", editing));
    render(createElement(App));
    expect(main().getByText(S.teams.detail.loading)).toBeTruthy();
    expect(main().queryByText(S.teams.detail.notFound)).toBeNull();
    await act(async () => paused.resolve());
    await main().findByRole("heading", {
      name: editing ? S.teams.detail.editTitle : sample.name,
      level: 1,
    });
    expect(main().queryByText(S.teams.detail.loading)).toBeNull();
  },
);

it.each([false, true])(
  "shows a team load error with a home link (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge();
    bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
    history.replaceState(null, "", teamPath("builders", editing));
    render(createElement(App));
    expect((await main().findByRole("alert")).textContent).toBe(S.teams.loadError);
    expect(main().getAllByText(S.teams.loadError)).toHaveLength(1);
    expect(main().queryByText(S.teams.detail.notFound)).toBeNull();
    expect(main().queryByText(S.teams.detail.loading)).toBeNull();
    expect(main().getByRole("link", { name: S.common.home })).toBeTruthy();
  },
);

it.each([
  "#/teams/missing",
  "#/teams/missing/edit",
  "#/teams/UPPER",
  "#/teams/two--parts",
  "#/teams/",
  "#/teams/%2F",
  "#/teams/builders/extra",
  "#/teams/builders/extra/edit",
])("shows not-found for %s", async (route) => {
  await installFakeBridge(library, [], [sample]);
  const user = userEvent.setup();
  history.replaceState(null, "", route);
  render(createElement(App));
  await main().findByText(S.teams.detail.notFound);
  expect(main().queryByRole("link", { name: S.teams.detail.editTitle })).toBeNull();
  expect(main().queryByRole("button", { name: /^Actions for/ })).toBeNull();
  await user.click(main().getByRole("link", { name: S.common.home }));
  await screen.findByRole("heading", { name: GREETING, level: 1 });
  expect(location.hash).toBe("#/");
});

it("pre-fills and edits all team fields, updating the detail page and list without reloading", async () => {
  const { bridge, team, user } = await openEdit();
  expect(location.hash).toBe(teamPath(team.id, true));
  expect(textbox(S.projects.fields.name).value).toBe(sample.name);
  expect(textbox(S.common.description).value).toBe(sample.description);
  expect(select(S.teams.type).value).toBe(sample.type);
  expect(
    main()
      .getAllByRole("textbox", { name: S.teams.roleLabel })
      .map((input) => (input as HTMLInputElement).value),
  ).toEqual(["Reviewer", "Lead Dev"]);
  expect(navLink(S.nav.teams).getAttribute("aria-current")).toBe("page");
  await user.clear(textbox(S.projects.fields.name));
  await user.type(textbox(S.projects.fields.name), "  Researchers  ");
  await user.selectOptions(select(S.teams.type), "research");
  await user.clear(textbox(S.common.description));
  await user.type(textbox(S.common.description), "New description");
  await user.clear(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }));
  await user.type(
    editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }),
    "  Researcher  ",
  );
  await user.click(editRow("Ada").getByRole("button", { name: S.teams.removeMember("Ada") }));
  await user.click(main().getByRole("button", { name: S.agentPicker.add("Lin") }));
  await user.type(editRow("Lin").getByRole("textbox", { name: S.teams.roleLabel }), "Writer");
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Researchers", level: 1 });
  expect(location.hash).toBe(teamPath(team.id));
  expect(main().getByText(S.types.research)).toBeTruthy();
  expect(main().getByText("New description")).toBeTruthy();
  expect(
    memberRows().map((row) => [
      within(row).getByRole("heading").textContent,
      row.querySelector(".member-card-role")?.textContent,
    ]),
  ).toEqual([
    ["Grace", "Researcher"],
    ["Lin", "Writer"],
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).toHaveBeenCalledExactlyOnceWith(team.id, {
    name: "Researchers",
    type: "research",
    description: "New description",
    leadAgentId: "grace",
    members: [
      { agentSlug: "grace", roleLabel: "Researcher" },
      { agentSlug: "lin", roleLabel: "Writer" },
    ],
  });
  expect(bridge.teams.create).not.toHaveBeenCalled();
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  expect(await bridge.teamStore.list()).toEqual([
    expect.objectContaining({ id: team.id, name: "Researchers", createdAt: team.createdAt }),
  ]);
  await user.click(navLink(S.nav.teams));
  const card = main().getByRole("heading", { name: "Researchers", level: 3 }).closest("a")!;
  expect(card.getAttribute("href")).toBe(teamPath(team.id));
  expect(within(card).getByText(S.types.research)).toBeTruthy();
});

it.each([false, true])(
  "edits a deleted member row and can save with or without it (remove: %s)",
  async (remove) => {
    const { bridge, team, user } = await openEdit("grace");
    const row = editRow(S.teams.detail.deleted);
    expect((row.getByRole("textbox", { name: S.teams.roleLabel }) as HTMLInputElement).value).toBe(
      "Reviewer",
    );
    if (remove)
      await user.click(
        row.getByRole("button", { name: S.teams.removeMember(S.teams.detail.deleted) }),
      );
    await user.type(textbox(S.projects.fields.name), " renamed");
    await user.click(main().getByRole("button", { name: S.edit.save }));
    await main().findByRole("heading", { name: "Builders renamed", level: 1 });
    expect(location.hash).toBe(teamPath(team.id));
    expect(memberRows()).toHaveLength(remove ? 1 : 2);
    expect(!!main().queryByText(S.teams.detail.deleted)).toBe(!remove);
    expect((await bridge.teamStore.list())[0].members).toEqual(
      remove ? [sample.members[1]] : sample.members,
    );
  },
);

it("cancels changed edits back to the saved team", async () => {
  const { bridge, team, user } = await openEdit();
  await user.type(textbox(S.projects.fields.name), " changed");
  await user.click(main().getByRole("button", { name: S.builder.cancel }));
  await main().findByRole("heading", { name: sample.name, level: 1 });
  expect(location.hash).toBe(teamPath(team.id));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).not.toHaveBeenCalled();
});

it.each(["untouched", "restored", "whitespace"])(
  "leaves an %s edit without prompting",
  async (kind) => {
    const { user, bridge } = await openEdit();
    if (kind === "whitespace") {
      await user.type(textbox(S.projects.fields.name), "  ");
      await user.type(textbox(S.common.description), "  {Enter}  ");
      for (const role of main().getAllByRole("textbox", { name: S.teams.roleLabel }))
        await user.type(role, "  ");
    }
    if (kind === "restored") {
      await user.type(editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "x");
      await user.keyboard("{Backspace}");
      await user.selectOptions(select(S.teams.type), "writing");
      await user.selectOptions(select(S.teams.type), "code");
      await user.click(main().getByRole("button", { name: S.agentPicker.add("Lin") }));
      await user.click(editRow("Lin").getByRole("button", { name: S.teams.removeMember("Lin") }));
    }
    await user.click(navLink(S.nav.teams));
    await main().findByText(S.teams.saved);
    expect(location.hash).toBe("#/teams");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.teams.update).not.toHaveBeenCalled();
  },
);

it.each(["name", "type", "description", "add", "remove", "role", "order"])(
  "prompts before leaving after changing %s",
  async (kind) => {
    const { user, team, bridge } = await openEdit();
    if (kind === "name") await user.type(textbox(S.projects.fields.name), " changed");
    if (kind === "type") await user.selectOptions(select(S.teams.type), "writing");
    if (kind === "description") await user.clear(textbox(S.common.description));
    if (kind === "add") {
      await user.click(main().getByRole("button", { name: S.agentPicker.add("Lin") }));
    }
    if (kind === "remove")
      await user.click(
        editRow("Grace").getByRole("button", { name: S.teams.removeMember("Grace") }),
      );
    if (kind === "role")
      await user.type(
        editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }),
        " changed",
      );
    if (kind === "order") {
      await user.click(
        editRow("Grace").getByRole("button", { name: S.teams.removeMember("Grace") }),
      );
      await user.click(main().getByRole("button", { name: S.agentPicker.add("Grace") }));
      await user.type(
        editRow("Grace").getByRole("textbox", { name: S.teams.roleLabel }),
        "Reviewer",
      );
    }
    await user.click(navLink(S.nav.teams));
    await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await user.click(screen.getByRole("button", { name: S.builder.stay }));
    expect(location.hash).toBe(teamPath(team.id, true));
    await user.click(navLink(S.nav.teams));
    await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await user.click(screen.getByRole("button", { name: S.builder.discard }));
    await user.click(main().getByRole("heading", { name: "Builders", level: 3 }));
    await main().findByRole("heading", { name: sample.name, level: 1 });
    expect(bridge.teams.update).not.toHaveBeenCalled();
  },
);

it.each(["invalid", "storage"] as const)(
  "keeps edits after an update %s error and allows retry",
  async (code) => {
    const { bridge, team, user } = await openEdit();
    bridge.teams.update.mockResolvedValueOnce({ ok: false, code });
    await user.type(textbox(S.projects.fields.name), " changed");
    await user.click(main().getByRole("button", { name: S.edit.save }));
    expect((await main().findByRole("alert")).textContent).toBe(
      code === "invalid" ? S.teams.invalidError : S.teams.saveError,
    );
    expect(location.hash).toBe(teamPath(team.id, true));
    expect(textbox(S.projects.fields.name).value).toBe("Builders changed");
    expect(await bridge.teamStore.list()).toEqual([team]);
    await user.click(main().getByRole("button", { name: S.edit.save }));
    await main().findByRole("heading", { name: "Builders changed", level: 1 });
    expect(bridge.teams.update).toHaveBeenCalledTimes(2);
  },
);

it("confirms deletion, removes the sidebar team and returns to the list while retaining its agents", async () => {
  const { bridge, team, user } = await openTeam();
  await chooseDelete(user, team.name);
  let dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  expect(dialog.getByText(S.teams.detail.deleteDescription)).toBeTruthy();
  expect(dialog.getByText(team.name)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(bridge.teams.delete).not.toHaveBeenCalled();
  expect(location.hash).toBe(teamPath(team.id));
  await chooseDelete(user, team.name);
  dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.teams.detail.delete }));
  await screen.findByText(S.home.noTeams);
  expect(location.hash).toBe("#/teams");
  expect(screen.queryByRole("link", { name: /Builders/ })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.delete).toHaveBeenCalledExactlyOnceWith(team.id);
  expect(bridge.teams.list).toHaveBeenCalledOnce();
  expect(await bridge.teamStore.list()).toEqual([]);
  expect((await bridge.store.list()).map((agent) => agent.id)).toEqual(["ada", "grace", "lin"]);
  await user.click(navLink(S.nav.agents));
  expect(main().getByRole("heading", { name: "Grace" })).toBeTruthy();
});

it("returns to the list and removes the entry when the team was already deleted", async () => {
  const { bridge, team, user } = await openTeam();
  await bridge.teamStore.delete(team.id);
  await chooseDelete(user, team.name);
  const dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.teams.detail.delete }));
  await screen.findByText(S.home.noTeams);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("link", { name: /Builders/ })).toBeNull();
  expect(location.hash).toBe("#/teams");
});

it("keeps a failed delete dialog open with an error and allows retry", async () => {
  const { bridge, team, user } = await openTeam();
  bridge.teams.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await chooseDelete(user, team.name);
  const dialog = within(await screen.findByRole("dialog", { name: S.teams.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.teams.detail.delete }));
  expect((await dialog.findByRole("alert")).textContent).toBe(S.teams.detail.deleteError);
  expect(location.hash).toBe(teamPath(team.id));
  expect(await bridge.teamStore.list()).toEqual([team]);
  await user.click(dialog.getByRole("button", { name: S.teams.detail.delete }));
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

async function pick(user: Awaited<ReturnType<typeof openProfile>>, name: string) {
  await user.click(main().getByRole("button", { name: S.teams.addMember.open }));
  const dialog = within(await screen.findByRole("dialog", { name: S.teams.addMember.title }));
  await user.click(dialog.getByRole("button", { name: S.agentPicker.add(name) }));
  return dialog;
}

it("adds a member with a required role, keeping the lead, cover and other members", async () => {
  const input: TeamInput = { ...sample, leadAgentId: "ada", cover: "tall-ship" };
  const { bridge, team, user } = await openTeam(input);
  const dialog = await pick(user, "Lin");
  const role = dialog.getByRole("textbox", { name: S.teams.roleLabel });
  expect(document.activeElement).toBe(role);
  await user.click(dialog.getByRole("button", { name: S.teams.addMember.save }));
  expect(dialog.getByRole("alert").textContent).toBe(S.teams.roleError);
  expect(bridge.teams.update).not.toHaveBeenCalled();
  await user.type(role, "  Writer {Enter}");
  await main().findByRole("heading", { name: "Lin", level: 3 });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.update).toHaveBeenCalledExactlyOnceWith(team.id, {
    ...input,
    members: [...sample.members, { agentSlug: "lin", roleLabel: "Writer" }],
  });
  expect((await bridge.teamStore.list())[0]).toMatchObject({
    leadAgentId: "ada",
    cover: "tall-ship",
  });
  expect(main().getByText(S.teams.allAdded)).toBeTruthy();
  expect(
    (main().getByRole("button", { name: S.teams.addMember.open }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

it("keeps the add-member dialog and its text after a failed save, and can go back to the list", async () => {
  const { bridge, team, user } = await openTeam();
  bridge.teams.update.mockResolvedValueOnce({ ok: false, code: "storage" });
  const dialog = await pick(user, "Lin");
  await user.type(dialog.getByRole("textbox", { name: S.teams.roleLabel }), "Writer{Enter}");
  expect((await dialog.findByRole("alert")).textContent).toBe(S.teams.saveError);
  expect((dialog.getByRole("textbox", { name: S.teams.roleLabel }) as HTMLInputElement).value).toBe(
    "Writer",
  );
  expect(await bridge.teamStore.list()).toEqual([team]);
  await user.click(dialog.getByRole("button", { name: S.teams.addMember.back }));
  await user.click(dialog.getByRole("button", { name: S.agentPicker.add("Lin") }));
  await user.click(dialog.getByRole("button", { name: S.teams.addMember.save }));
  await main().findByRole("heading", { name: "Lin", level: 3 });
  expect((await bridge.teamStore.list())[0].members).toHaveLength(3);
});

it("adds a second member on top of a first one that is still saving", async () => {
  const { bridge, user } = await openTeam({ ...sample, members: [sample.members[0]] });
  const paused = deferred();
  const update = bridge.teams.update.getMockImplementation()!;
  bridge.teams.update.mockImplementationOnce(async (...args) => {
    await paused.promise;
    return update(...args);
  });
  let dialog = await pick(user, "Ada");
  await user.type(dialog.getByRole("textbox", { name: S.teams.roleLabel }), "Lead Dev{Enter}");
  await user.keyboard("{Escape}");
  dialog = await pick(user, "Lin");
  await user.type(dialog.getByRole("textbox", { name: S.teams.roleLabel }), "Writer{Enter}");
  expect(bridge.teams.update).toHaveBeenCalledOnce();
  await act(async () => paused.resolve());
  await main().findByRole("heading", { name: "Lin", level: 3 });
  expect((await bridge.teamStore.list())[0].members.map((member) => member.agentSlug)).toEqual([
    "grace",
    "ada",
    "lin",
  ]);
});

it("lists each team's member count and every member's teams on the Teams page", async () => {
  await installFakeBridge(
    library,
    [],
    [
      sample,
      { name: "Writers", type: "writing", members: [{ agentSlug: "ada", roleLabel: "Editor" }] },
    ],
  );
  history.replaceState(null, "", "#/teams");
  render(createElement(App));
  const table = within(await main().findByRole("table"));
  expect(
    table
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ),
  ).toEqual([
    [
      ["Ada", agentPath("ada")],
      ["Builders", teamPath("builders")],
      ["Writers", teamPath("writers")],
    ],
    [
      ["Grace", agentPath("grace")],
      ["Builders", teamPath("builders")],
    ],
  ]);
  const card = (name: string) =>
    within(main().getByRole("heading", { name, level: 3 }).closest("li")!);
  expect(card("Builders").getByText(S.teams.list.count(2))).toBeTruthy();
  expect(card("Writers").getByText(S.teams.list.count(1))).toBeTruthy();
  expect(card("Writers").getByText(S.teams.list.noDescription)).toBeTruthy();
});

it("does not call a failed team load empty, and says when member names cannot load", async () => {
  const bridge = await installFakeBridge(library, [], [sample]);
  bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", "#/teams");
  render(createElement(App));
  expect((await main().findByRole("alert")).textContent).toBe(S.teams.loadError);
  expect(main().queryByText(S.home.noTeams)).toBeNull();
  expect(main().getByRole("link", { name: S.home.newTeam })).toBeTruthy();
  cleanup();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect(await main().findByText(S.teams.detail.namesLoadError)).toBeTruthy();
  expect(main().queryByText(S.teams.list.noMembers)).toBeNull();
});

describe("team lead", () => {
  const bo = {
    ...unsupportedAgent(),
    ...draft("Bo"),
    id: "bo",
    backend: unsupportedAgent().backend,
  };
  const withBo: TeamInput = {
    ...sample,
    members: [{ agentSlug: "bo", roleLabel: "Planner" }, ...sample.members],
    leadAgentId: "bo",
  };
  const formLead = (name: string) => main().getByText(`${S.teams.lead}: ${name}`);

  it.each([
    { saved: "can run sessions", input: { ...sample, leadAgentId: "ada" }, expected: "Ada" },
    { saved: "can't run sessions", input: withBo, expected: "Grace" },
    {
      saved: "was deleted",
      input: { ...sample, leadAgentId: "ada" },
      deleted: "ada",
      expected: "Grace",
    },
  ])(
    "puts the badge on the agent the task starts with when the saved lead $saved",
    async ({ input, deleted, expected }) => {
      const bridge = await installFakeBridge([...library, bo], [], [input]);
      if (deleted) await bridge.store.delete(deleted);
      await openProfile(input.name, S.nav.teams);
      await main().findByRole("heading", { name: "Grace", level: 3 });
      expect(badgeNames()).toEqual([expected]);
      expect(formLead(expected)).toBeTruthy();
      expect((await bridge.teamStore.list())[0].leadAgentId).toBe(input.leadAgentId);
    },
  );

  it("keeps the badge on the saved lead while agents load, then moves it to the agent that can run", async () => {
    const bridge = await installFakeBridge([...library, bo], [], [withBo]);
    const paused = deferred();
    const list = bridge.list.getMockImplementation()!;
    bridge.list.mockImplementationOnce(async () => {
      await paused.promise;
      return list();
    });
    history.replaceState(null, "", teamPath("builders"));
    render(createElement(App));
    await main().findByRole("heading", { name: withBo.name, level: 1 });
    expect(badgeNames()).toEqual(["bo"]);
    await act(async () => paused.resolve());
    await main().findByRole("heading", { name: "Grace", level: 3 });
    expect(badgeNames()).toEqual(["Grace"]);
  });

  it("keeps the badge on the saved lead when no member can run", async () => {
    const input: TeamInput = { ...withBo, members: [withBo.members[0]] };
    await installFakeBridge([...library, bo], [], [input]);
    await openProfile(input.name, S.nav.teams);
    await main().findByRole("heading", { name: "Bo", level: 3 });
    expect(badgeNames()).toEqual(["Bo"]);
    expect(main().getByText(S.teams.noLead)).toBeTruthy();
  });
});
