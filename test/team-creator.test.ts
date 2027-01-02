// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_AGENT_ROUTE, NEW_TEAM_ROUTE, teamPath } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import { ITEM_TYPE_IDS } from "../src/item-types.js";
import type { SavedTeam } from "../src/teams/team.js";
import type { SavedAgent } from "../src/agents/agent.js";
import type { StorageResult } from "../src/storage-result.js";
import { deferred, draft, identity, savedAgent } from "./agent-fixtures.js";
import { chooseCreate, installFakeBridge, navLink, select, textbox } from "./fake-bridge.js";

const library = [savedAgent(), savedAgent({ ...draft("Grace"), id: "grace" })];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

const addable = () =>
  screen
    .queryAllByRole("button", { name: /^Add / })
    .map((button) => button.getAttribute("aria-label"));
async function openCreator(agents = library) {
  const bridge = await installFakeBridge(agents);
  const user = userEvent.setup();
  render(createElement(App));
  await chooseCreate(user, S.home.newTeam);
  if (agents.length) await screen.findByRole("button", { name: S.agentPicker.add("Ada") });
  return { user, bridge };
}
async function nameAndType(user: ReturnType<typeof userEvent.setup>, name = "Builders") {
  await user.type(textbox(S.projects.fields.name), name);
  await user.selectOptions(select(S.teams.type), "code");
}
async function add(user: ReturnType<typeof userEvent.setup>, agent = "Ada") {
  await user.click(screen.getByRole("button", { name: S.agentPicker.add(agent) }));
}
async function chooseCover(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: S.identity.changeCover }));
  await user.click(
    within(await screen.findByRole("dialog", { name: S.identity.changeCover })).getByRole(
      "button",
      { name },
    ),
  );
}
const coverSrc = () =>
  screen.getByRole("main").querySelector(".project-cover")!.getAttribute("src");
function row(name: string) {
  return within(within(screen.getByRole("main")).getByRole("heading", { name }).closest("li")!);
}

it.each(["#/", "#/teams"])(
  "opens New Team from %s with all fields and shared type options",
  async (route) => {
    history.replaceState(null, "", route);
    const { bridge } = await openCreator();
    expect(location.hash).toBe(NEW_TEAM_ROUTE);
    expect(screen.getByRole("heading", { name: S.home.newTeam })).toBeTruthy();
    expect(textbox(S.projects.fields.name).required).toBe(true);
    expect(textbox(S.common.description)).toBeTruthy();
    const type = select(S.teams.type);
    expect(type.required).toBe(true);
    expect(type.value).toBe("");
    expect([...type.options].map((option) => option.value)).toEqual(["", ...ITEM_TYPE_IDS]);
    expect([...type.options].slice(1).map((option) => option.textContent)).toEqual(
      ITEM_TYPE_IDS.map((id) => S.types[id]),
    );
    expect(addable()).toEqual(["Add Ada", "Add Grace"]);
    expect(bridge.teams.create).not.toHaveBeenCalled();
  },
);

it("opens the empty Teams section from the sidebar", async () => {
  await installFakeBridge();
  const user = userEvent.setup();
  render(createElement(App));
  const nav = navLink(S.nav.teams);
  expect(nav.getAttribute("href")).toBe("#/teams");
  await user.click(nav);
  expect(nav.getAttribute("aria-current")).toBe("page");
  const teams = within(screen.getByRole("region", { name: S.nav.teams }));
  expect(teams.getByText(S.home.noTeams)).toBeTruthy();
  expect(teams.queryByText(S.teams.saved)).toBeNull();
  expect(teams.getByRole("link", { name: S.home.newTeam }).getAttribute("href")).toBe(
    NEW_TEAM_ROUTE,
  );
  expect(screen.queryByText(S.home.noProjects)).toBeNull();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
});

it("opens directly from the hash and links to New Agent when the library is empty", async () => {
  const bridge = await installFakeBridge();
  history.replaceState(null, "", NEW_TEAM_ROUTE);
  const user = userEvent.setup();
  render(createElement(App));
  expect(screen.getByRole("heading", { name: S.home.newTeam })).toBeTruthy();
  expect(await screen.findByText(S.teams.noAgents, { exact: false })).toBeTruthy();
  expect(addable()).toEqual([]);
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.create).not.toHaveBeenCalled();
});

it("shows a loading hint until the member library has loaded successfully", async () => {
  const bridge = await installFakeBridge(library);
  const load = deferred<StorageResult<SavedAgent[]>>();
  bridge.list.mockReturnValueOnce(load.promise);
  history.replaceState(null, "", NEW_TEAM_ROUTE);
  render(createElement(App));
  expect(screen.getByText(S.library.loading)).toBeTruthy();
  expect(screen.queryByText(S.teams.noAgents, { exact: false })).toBeNull();
  expect(addable()).toEqual([]);
  await act(async () => {
    load.resolve({ ok: true, value: await bridge.store.list() });
  });
  expect(addable()).toEqual(["Add Ada", "Add Grace"]);
  expect(screen.queryByText(S.library.loading)).toBeNull();
  expect(screen.queryByText(S.teams.noAgents, { exact: false })).toBeNull();
});

it("shows a member library load error instead of the create-agent hint after a failure", async () => {
  const bridge = await installFakeBridge();
  const load = deferred<StorageResult<SavedAgent[]>>();
  bridge.list.mockReturnValueOnce(load.promise);
  history.replaceState(null, "", NEW_TEAM_ROUTE);
  render(createElement(App));
  expect(screen.getByText(S.library.loading)).toBeTruthy();
  await act(async () => {
    load.resolve({ ok: false, code: "storage" });
  });
  const members = within(screen.getByRole("group", { name: S.teams.members }));
  expect(members.getByRole("alert").textContent).toBe(S.library.loadError);
  expect(screen.getAllByText(S.library.loadError)).toHaveLength(1);
  expect(screen.queryByText(S.library.loading)).toBeNull();
  expect(screen.queryByText(S.teams.noAgents, { exact: false })).toBeNull();
  expect(members.queryByRole("link", { name: S.home.newAgent })).toBeNull();
  expect(addable()).toEqual([]);
});

it("removes added agents from the picker, blocks duplicates, and restores removed agents", async () => {
  const { user, bridge } = await openCreator();
  await add(user);
  expect(addable()).toEqual(["Add Grace"]);
  expect(document.activeElement).toBe(row("Ada").getByRole("textbox", { name: S.teams.roleLabel }));
  expect(screen.getAllByRole("textbox", { name: S.teams.roleLabel })).toHaveLength(1);
  await add(user, "Grace");
  expect(addable()).toEqual([]);
  expect(screen.getByText(S.teams.allAdded)).toBeTruthy();
  await user.click(row("Ada").getByRole("button", { name: S.teams.removeMember("Ada") }));
  expect(addable()).toEqual(["Add Ada"]);
  expect(document.activeElement?.textContent).toBe(S.teams.memberCount(1));
  expect(screen.queryByText(S.teams.allAdded)).toBeNull();
  await add(user);
  expect(screen.getAllByRole("textbox", { name: S.teams.roleLabel })).toHaveLength(2);
  expect(bridge.teams.create).not.toHaveBeenCalled();
});

it("focuses an empty name and keeps the form open without saving", async () => {
  const { user, bridge } = await openCreator();
  await user.selectOptions(select(S.teams.type), "code");
  await user.type(textbox(S.projects.fields.name), "   ");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  const name = textbox(S.projects.fields.name);
  expect(screen.getByRole("alert").textContent).toBe(S.teams.nameError);
  expect(document.activeElement).toBe(name);
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(
    S.teams.nameError,
  );
  expect(location.hash).toBe(NEW_TEAM_ROUTE);
  expect(bridge.teams.create).not.toHaveBeenCalled();
});

it("requires a type before saving and focuses its select", async () => {
  const { user, bridge } = await openCreator();
  await user.type(textbox(S.projects.fields.name), "Builders");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  expect(screen.getByRole("alert").textContent).toBe(S.teams.typeError);
  expect(document.activeElement).toBe(select(S.teams.type));
  expect(select(S.teams.type).getAttribute("aria-invalid")).toBe("true");
  expect(location.hash).toBe(NEW_TEAM_ROUTE);
  expect(bridge.teams.create).not.toHaveBeenCalled();
});

it("focuses the first empty role, shows row errors and preserves other member roles", async () => {
  const { user, bridge } = await openCreator();
  await nameAndType(user);
  await add(user);
  await add(user, "Grace");
  await user.type(row("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "   ");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  expect(document.activeElement).toBe(row("Ada").getByRole("textbox", { name: S.teams.roleLabel }));
  expect(row("Ada").getByRole("alert").textContent).toBe(S.teams.roleError);
  await user.type(row("Ada").getByRole("textbox", { name: S.teams.roleLabel }), "Lead Dev");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  expect(document.activeElement).toBe(
    row("Grace").getByRole("textbox", { name: S.teams.roleLabel }),
  );
  expect(row("Grace").getByRole("alert").textContent).toBe(S.teams.roleError);
  expect(
    row("Grace").getByRole("textbox", { name: S.teams.roleLabel }).getAttribute("aria-invalid"),
  ).toBe("true");
  expect(row("Ada").queryByRole("alert")).toBeNull();
  expect(
    (row("Ada").getByRole("textbox", { name: S.teams.roleLabel }) as HTMLInputElement).value,
  ).toBe("Lead Dev");
  expect(location.hash).toBe(NEW_TEAM_ROUTE);
  expect(bridge.teams.create).not.toHaveBeenCalled();
  expect(await bridge.teamStore.list()).toEqual([]);
});

it("saves each member role, opens the team and shows one list item with a type badge", async () => {
  const { user, bridge } = await openCreator();
  await nameAndType(user, "  Builders  ");
  await user.type(textbox(S.common.description), "  Build together{Enter}Review changes  ");
  await add(user);
  await user.type(row("Ada").getByRole("textbox", { name: S.teams.roleLabel }), "  Lead Dev  ");
  await add(user, "Grace");
  await user.type(row("Grace").getByRole("textbox", { name: S.teams.roleLabel }), "Code Reviewer");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  await waitFor(() => expect(location.hash).toBe(teamPath("builders")));
  expect(bridge.teams.create).toHaveBeenCalledExactlyOnceWith({
    name: "Builders",
    type: "code",
    description: "Build together\nReview changes",
    leadAgentId: "ada",
    members: [
      { agentSlug: "ada", roleLabel: "Lead Dev" },
      { agentSlug: "grace", roleLabel: "Code Reviewer" },
    ],
  });
  await user.click(navLink(S.nav.teams));
  expect(screen.queryByText(S.home.noTeams)).toBeNull();
  const heading = screen.getByRole("heading", { name: "Builders" });
  expect(heading.closest("a")?.getAttribute("href")).toBe(teamPath("builders"));
  expect(within(heading.closest("li")!).getByText(S.types.code)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await bridge.teamStore.list()).toHaveLength(1);
});

it("saves a team with zero members", async () => {
  const { user, bridge } = await openCreator([]);
  await nameAndType(user);
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  await waitFor(() => expect(location.hash).toBe(teamPath("builders")));
  expect((await bridge.teamStore.list())[0].members).toEqual([]);
});

it("cancels a filled team without saving or prompting", async () => {
  const { user, bridge } = await openCreator();
  await nameAndType(user);
  await add(user);
  await user.click(screen.getByRole("button", { name: S.builder.cancel }));
  expect(location.hash).toBe("#/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.teams.create).not.toHaveBeenCalled();
  expect(await bridge.teamStore.list()).toEqual([]);
});

it.each(["untouched", "picker only", "whitespace", "cleared", "removed member"])(
  "leaves a %s draft without a dirty prompt",
  async (kind) => {
    const { user, bridge } = await openCreator();
    if (kind === "picker only")
      await user.type(screen.getByRole("searchbox", { name: S.library.search }), "ada{Enter}");
    if (kind === "whitespace") await user.type(textbox(S.common.description), "  {Enter}  ");
    if (kind === "cleared") {
      await user.type(textbox(S.projects.fields.name), "Clear this");
      await user.clear(textbox(S.projects.fields.name));
    }
    if (kind === "removed member") {
      await add(user);
      await user.click(row("Ada").getByRole("button", { name: S.teams.removeMember("Ada") }));
    }
    await user.click(navLink(S.nav.teams));
    expect(location.hash).toBe("#/teams");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("heading", { name: S.home.newTeam })).toBeNull();
    expect(bridge.teams.create).not.toHaveBeenCalled();
  },
);

it.each(["name", "type", "description", "member", "cover"])(
  "prompts after changing %s, keeps input on stay, and discards without saving",
  async (kind) => {
    const { user, bridge } = await openCreator();
    if (kind === "type") await user.selectOptions(select(S.teams.type), "code");
    if (kind === "name") await user.type(textbox(S.projects.fields.name), "Draft");
    if (kind === "description") await user.type(textbox(S.common.description), "Draft");
    if (kind === "member") await add(user);
    if (kind === "cover") await chooseCover(user, "Tall ship");
    await user.click(navLink(S.nav.teams));
    await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await user.click(screen.getByRole("button", { name: S.builder.stay }));
    expect(location.hash).toBe(NEW_TEAM_ROUTE);
    if (kind === "type") expect(select(S.teams.type).value).toBe("code");
    if (kind === "name") expect(textbox(S.projects.fields.name).value).toBe("Draft");
    if (kind === "description") expect(textbox(S.common.description).value).toBe("Draft");
    if (kind === "member") expect(row("Ada")).toBeTruthy();
    if (kind === "cover") expect(coverSrc()).toContain("tall-ship");
    await user.click(navLink(S.nav.teams));
    await screen.findByRole("dialog", { name: S.builder.leaveTitle });
    await user.click(screen.getByRole("button", { name: S.builder.discard }));
    expect(location.hash).toBe("#/teams");
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(screen.getByRole("link", { name: S.nav.agents }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.teams.create).not.toHaveBeenCalled();
  },
);

it.each(["storage", "invalid", "keychain", "rejection"] as const)(
  "retains input on a %s error and allows a retry",
  async (kind) => {
    const { user, bridge } = await openCreator();
    await nameAndType(user);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    if (kind === "rejection")
      bridge.teams.create.mockRejectedValueOnce(new Error("Private details"));
    else bridge.teams.create.mockResolvedValueOnce({ ok: false, code: kind });
    await user.click(screen.getByRole("button", { name: S.teams.save }));
    const expected =
      kind === "storage"
        ? S.teams.saveError
        : kind === "invalid"
          ? S.teams.invalidError
          : S.common.error;
    expect((await screen.findByRole("alert")).textContent).toBe(expected);
    if (kind === "keychain" || kind === "rejection")
      expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    else expect(log).not.toHaveBeenCalled();
    expect(textbox(S.projects.fields.name).value).toBe("Builders");
    expect(location.hash).toBe(NEW_TEAM_ROUTE);
    expect(await bridge.teamStore.list()).toEqual([]);
    await user.selectOptions(select(S.teams.type), "research");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: S.teams.save }));
    await waitFor(() => expect(location.hash).toBe(teamPath("builders")));
    expect(bridge.teams.create).toHaveBeenCalledTimes(2);
  },
);

it("lists saved teams with shared type badges", async () => {
  const bridge = await installFakeBridge(
    library,
    [{ name: "App", type: "code" }],
    ITEM_TYPE_IDS.map((type) => ({ name: `${type} team`, type, members: [] })),
  );
  history.replaceState(null, "", "#/teams");
  render(createElement(App));
  await screen.findByRole("heading", { name: `${ITEM_TYPE_IDS[0]} team` });
  const teams = within(within(screen.getByRole("main")).getByRole("region", { name: S.nav.teams }));
  for (const type of ITEM_TYPE_IDS) {
    const heading = teams.getByRole("heading", { name: `${type} team` });
    expect(heading.closest("a")?.getAttribute("href")).toBe(teamPath(`${type}-team`));
    expect(within(heading.closest("li")!).getByText(S.types[type])).toBeTruthy();
  }
  expect(bridge.teams.list).toHaveBeenCalledOnce();
});

it("shows a team load error while retaining agents and projects", async () => {
  const bridge = await installFakeBridge(library, [{ name: "App", type: "code" }]);
  bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect((await screen.findByRole("alert")).textContent).toBe(S.teams.loadError);
  expect(await screen.findByRole("link", { name: "App" })).toBeTruthy();
  await userEvent.setup().click(navLink(S.nav.agents));
  expect(await screen.findByRole("heading", { name: "Ada" })).toBeTruthy();
});

it("merges a late startup list with newly saved teams, deduplicating and sorting", async () => {
  const bridge = await installFakeBridge();
  const load = deferred<StorageResult<SavedTeam[]>>();
  bridge.teams.list.mockReturnValueOnce(load.promise);
  const user = userEvent.setup();
  history.replaceState(null, "", NEW_TEAM_ROUTE);
  render(createElement(App));
  await nameAndType(user, "Zebra");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  await waitFor(() => expect(location.hash).toBe(teamPath("zebra")));
  const saved = (await bridge.teamStore.list())[0];
  await act(async () => {
    load.resolve({
      ok: true,
      value: [
        saved,
        { ...saved, id: "apple", name: "Apple" },
        { ...saved, id: "first", name: "First", createdAt: "2020-01-01T00:00:00.000Z" },
      ],
    });
  });
  await user.click(navLink(S.nav.teams));
  const region = within(screen.getByRole("main")).getByRole("region", { name: S.nav.teams });
  expect(
    within(region)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent),
  ).toEqual(["First", "Apple", "Zebra"]);
});

it("blocks double saves and keeps a newer draft open when an earlier save finishes", async () => {
  const { user, bridge } = await openCreator();
  const saving = deferred<StorageResult<SavedTeam>>();
  bridge.teams.create.mockReturnValueOnce(saving.promise);
  await nameAndType(user, "Earlier draft");
  const save = screen.getByRole("button", { name: S.teams.save });
  await user.dblClick(save);
  expect(bridge.teams.create).toHaveBeenCalledOnce();
  expect(save.hasAttribute("disabled")).toBe(true);
  await user.click(navLink(S.nav.teams));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  await user.click(screen.getByRole("link", { name: S.home.newTeam }));
  await nameAndType(user, "New draft");
  await act(async () => {
    saving.resolve({
      ok: true,
      value: await bridge.teamStore.create({ name: "Earlier draft", type: "code", members: [] }),
    });
  });
  expect(location.hash).toBe(NEW_TEAM_ROUTE);
  expect(textbox(S.projects.fields.name).value).toBe("New draft");
  await user.click(navLink(S.nav.teams));
  await user.click(await screen.findByRole("button", { name: S.builder.discard }));
  expect(await screen.findByRole("heading", { name: "Earlier draft" })).toBeTruthy();
});

it("takes labels, hints, placeholders and errors from strings.ts", async () => {
  const { user } = await openCreator([]);
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  const wording = new Set<string>();
  function collect(value: unknown) {
    if (typeof value === "string") wording.add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  }
  collect(S);
  wording.add(S.teams.memberCount(0));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = node.textContent?.trim();
    if (text) expect(wording.has(text), text).toBe(true);
  }
  for (const element of document.querySelectorAll("[aria-label], [placeholder]")) {
    for (const attribute of ["aria-label", "placeholder"]) {
      const value = element.getAttribute(attribute);
      if (value) expect(wording.has(value), value).toBe(true);
    }
  }
});

it("finds agents by name or role, and Enter in the search does not submit the form", async () => {
  const { user, bridge } = await openCreator([
    savedAgent(),
    savedAgent({ identity: identity({ name: "Grace", role: "Code reviewer" }), id: "grace" }),
  ]);
  await nameAndType(user);
  await user.type(screen.getByRole("searchbox", { name: S.library.search }), "reviewer{Enter}");
  expect(addable()).toEqual(["Add Grace"]);
  expect(bridge.teams.create).not.toHaveBeenCalled();
  await user.type(screen.getByRole("searchbox", { name: S.library.search }), " nobody");
  expect(addable()).toEqual([]);
  expect(screen.getByText(S.library.noMatches)).toBeTruthy();
});

it("follows the type's cover until one is chosen, and saves only a chosen cover", async () => {
  const { user, bridge } = await openCreator();
  const before = coverSrc();
  await nameAndType(user);
  const typeCover = coverSrc();
  expect(typeCover).not.toBe(before);
  await chooseCover(user, "Tall ship");
  expect(coverSrc()).toContain("tall-ship");
  await chooseCover(user, S.teams.autoCover);
  expect(coverSrc()).toBe(typeCover);
  await chooseCover(user, "Tall ship");
  await user.click(screen.getByRole("button", { name: S.teams.save }));
  await waitFor(() => expect(location.hash).toBe(teamPath("builders")));
  expect((await bridge.teamStore.list())[0].cover).toBe("tall-ship");
  expect(coverSrc()).toContain("tall-ship");
});
