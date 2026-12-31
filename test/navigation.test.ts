// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { agentPath, projectPath, teamPath } from "../ui/src/lib/hash-router";
import { identity, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

beforeEach(async () => { await installFakeBridge(); });
afterEach(() => {
  cleanup(); localStorage.clear(); history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

it("keeps the Home link first and all ten sidebar links in order", async () => {
  render(createElement(App));
  const sidebar = within(screen.getByRole("complementary"));
  const links = within(sidebar.getByRole("navigation")).getAllByRole("link");
  expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Home", "#/"], ["Agents", "#/agents"], ["Projects", "#/projects"], ["Teams", "#/teams"],
    ["Sessions", "#/sessions"], ["Review", "#/review"], ["Schedules", "#/schedules"], ["Workflows", "#/workflows"], ["Usage", "#/usage"], ["Files", "#/files"],
  ]);
  expect(sidebar.getByRole("link", { name: S.nav.settings }).getAttribute("href")).toBe("#/settings");
  expect(sidebar.getByRole("link", { name: S.profile.open }).getAttribute("href")).toBe("#/profile");
  for (const link of links) expect(link.getAttribute("title")).toBe(link.textContent);
  expect(sidebar.queryByRole("radiogroup", { name: S.theme.label })).toBeNull();
  expect(await screen.findByRole("heading", { name: S.home.start.title })).toBeTruthy();
});

it("lists saved agents, projects and teams as one compact row each in the sidebar", async () => {
  const agent = savedAgent();
  const imported = savedAgent({ id: "researcher", imported: true, identity: identity({ name: "Researcher", role: "Research helper" }) });
  const bridge = await installFakeBridge([agent], [{ name: "Website", type: "code" }], [{ name: "Writers", type: "writing", members: [] }]);
  bridge.list.mockResolvedValue({ ok: true, value: [agent, imported] });
  const [project] = await bridge.projectStore.list();
  const [team] = await bridge.teamStore.list();
  render(createElement(App));
  const sidebar = within(screen.getByRole("complementary"));
  const row = async (name: string) => (await sidebar.findByRole("heading", { name })).closest("a")!;
  const rows = [
    [await row("Ada"), "Code helper", agentPath(agent.id)],
    [await row("Researcher"), `Research helper · ${S.transfer.imported}`, agentPath(imported.id)],
    [await row("Website"), S.types.code, projectPath(project.id)],
    [await row("Writers"), S.types.writing, teamPath(team.id)],
  ] as const;
  for (const [link, detail, href] of rows) {
    expect(link.querySelector(".sidebar-row")).toBeTruthy();
    expect(within(link).getByText(detail)).toBeTruthy();
    expect(link.getAttribute("href")).toBe(href);
  }
  expect(rows[0][0].querySelector(".agent-dot")).toBeTruthy();
  expect(document.querySelector(".sidebar-lists [data-slot=\"badge\"]")).toBeNull();
  expect(document.querySelector(".sidebar-lists .library-card")).toBeNull();
});

it("collapses the sidebar to icons from its top button and remembers the choice", async () => {
  const user = userEvent.setup(); const view = render(createElement(App));
  const sidebar = within(screen.getByRole("complementary"));
  expect(sidebar.getByText(S.app.name)).toBeTruthy();
  const toggle = sidebar.getByRole("button", { name: S.nav.collapseSidebar });
  await user.click(toggle);
  expect(sidebar.queryByText(S.app.name)).toBeNull();
  expect(sidebar.getByRole("link", { name: S.nav.agents }).getAttribute("title")).toBe(S.nav.agents);

  view.unmount(); render(createElement(App));
  await user.click(screen.getByRole("button", { name: S.nav.expandSidebar }));
  expect(screen.getByText(S.app.name)).toBeTruthy();
  expect(screen.getByRole("button", { name: S.nav.collapseSidebar })).toBeTruthy();
});

it("opens Settings from the rail and marks its link current", async () => {
  const user = userEvent.setup(); render(createElement(App));
  const settings = within(screen.getByRole("complementary")).getByRole("link", { name: S.nav.settings });
  expect(settings.getAttribute("title")).toBe(S.nav.settings);
  expect(settings.getAttribute("aria-current")).toBeNull();
  await user.click(settings);
  expect(location.hash).toBe("#/settings");
  expect(await screen.findByRole("heading", { name: S.settings.title })).toBeTruthy();
  expect(settings.getAttribute("aria-current")).toBe("page");
  await user.click(screen.getByRole("link", { name: S.profile.open }));
  expect(settings.getAttribute("aria-current")).toBeNull();
});

it.each([
  ["#/settings/general", "page"], ["#/settings-other", null],
])("marks Settings current only for its route prefix: %s", (route, current) => {
  history.replaceState(null, "", route); render(createElement(App));
  expect(within(screen.getByRole("complementary")).getByRole("link", { name: S.nav.settings })
    .getAttribute("aria-current")).toBe(current);
  expect(within(screen.getByRole("main")).getByText(S.common.pageNotFound)).toBeTruthy();
});

it.each(["#/anything", "#/project/app", "#/sessions/a/b/c"])("shows a not-found page with a way home for %s", async (route) => {
  history.replaceState(null, "", route); render(createElement(App));
  const main = within(screen.getByRole("main"));
  expect(main.getByText(S.common.pageNotFound)).toBeTruthy();
  await userEvent.setup().click(main.getByRole("link", { name: S.common.home }));
  expect(location.hash).toBe("#/");
  expect(await main.findByRole("heading", { name: S.home.start.title })).toBeTruthy();
});

it.each([
  ["#/agents/new", S.nav.agents], ["#/projects/new", S.nav.projects], ["#/teams/new", S.nav.teams],
])("marks only the parent section current on a create page: %s", (route, label) => {
  history.replaceState(null, "", route); render(createElement(App));
  const links = within(within(screen.getByRole("complementary")).getByRole("navigation")).getAllByRole("link");
  expect(links.filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent)).toEqual([label]);
});

it("opens the profile page and its Theme card from the rail avatar", async () => {
  const user = userEvent.setup(); render(createElement(App));
  const profile = within(screen.getByRole("complementary")).getByRole("link", { name: S.profile.open });
  expect(profile.getAttribute("title")).toBe(S.profile.open);
  expect(profile.getAttribute("aria-current")).toBeNull();
  expect(profile.querySelector("svg")).toBeTruthy();
  await user.click(profile);
  expect(location.hash).toBe("#/profile");
  const main = within(screen.getByRole("main"));
  expect(await main.findByRole("heading", { name: S.profile.open, level: 1 })).toBeTruthy();
  expect(main.getByRole("heading", { name: S.profile.identity })).toBeTruthy();
  const heading = main.getByRole("heading", { name: S.theme.label, level: 2 });
  const card = within(heading.closest('[data-slot="card"]')! as HTMLElement);
  const toggle = within(card.getByRole("radiogroup", { name: S.theme.label }));
  expect(toggle.getAllByRole("radio").map((item) => item.textContent)).toEqual([
    S.theme.auto, S.theme.light, S.theme.dark,
  ]);
  expect(profile.getAttribute("aria-current")).toBe("page");
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(profile.getAttribute("aria-current")).toBeNull();
  expect(main.queryByRole("radiogroup", { name: S.theme.label })).toBeNull();
});
