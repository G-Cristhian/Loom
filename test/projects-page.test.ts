// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { NEW_PROJECT_ROUTE, projectPath, sessionContinuePath, sessionPath } from "../ui/src/lib/hash-router";
import { identity, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge, select } from "./fake-bridge.js";

const text = S.projects.list;
const main = () => within(screen.getByRole("main"));
const cards = () => main().getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

/** Three projects, oldest first, with Beta used most recently through a session. */
async function openPage() {
  vi.useFakeTimers({ toFake: ["Date"] });
  const bridge = await installFakeBridge([savedAgent(), savedAgent({ identity: identity({ name: "Grace", role: "Reviewer" }) })]);
  vi.setSystemTime(new Date("2026-03-01T12:00:00"));
  await bridge.projectStore.create({ type: "research", name: "Beta", question: "Why do tides change?" });
  vi.setSystemTime(new Date("2026-04-01T12:00:00"));
  await bridge.projectStore.create({ type: "code", name: "Gamma", description: "Compiler work" });
  await bridge.projectStore.setAgents("gamma", ["ada"]);
  vi.setSystemTime(new Date("2026-04-20T12:00:00"));
  await bridge.projectStore.create({ type: "code", name: "Alpha" });
  vi.setSystemTime(new Date("2026-04-25T09:00:00"));
  const create = (title: string, projectId?: string) => bridge.sessionStore.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: title, projectId });
  const session = await create("Read the tables", "beta");
  await create("Unrelated chat");
  vi.setSystemTime(new Date("2026-04-25T12:00:00"));
  history.replaceState(null, "", "#/projects");
  const user = userEvent.setup();
  render(createElement(App));
  await main().findByRole("link", { name: "Read the tables" });
  // Agents and sessions load separately.
  await main().findByRole("option", { name: "Ada" });
  return { bridge, session, user };
}

it("shows each project's summary, agents and last activity, and counts them", async () => {
  await openPage();
  expect(cards()).toEqual(["Beta", "Alpha", "Gamma"]);
  expect(main().getByText("3")).toBeTruthy();
  const card = (name: string) => within(main().getByRole("heading", { name, level: 3 }).closest("li")!);
  // A research project has no description, so its question stands in. The session is newer than the project.
  expect(card("Beta").getByText("Why do tides change?")).toBeTruthy();
  expect(card("Beta").getByText(/^Last activity 3h/)).toBeTruthy();
  expect(card("Alpha").getByText(text.noDescription)).toBeTruthy();
  expect(card("Alpha").getByText(text.noAgents)).toBeTruthy();
  expect(card("Gamma").getByRole("img", { name: "Ada" })).toBeTruthy();
  expect(card("Gamma").getByRole("link").getAttribute("href")).toBe(projectPath("gamma"));
});

it("filters by type, agent and time, sorts, and clears filters", async () => {
  const { user } = await openPage();
  await user.selectOptions(select(text.typeFilter), "code");
  expect(cards()).toEqual(["Alpha", "Gamma"]);
  await user.selectOptions(select(text.agentFilter), "ada");
  expect(cards()).toEqual(["Gamma"]);
  await user.selectOptions(select(text.timeFilter), "week");
  expect(main().getByText(text.noMatches).getAttribute("role")).toBe("status");
  await user.click(main().getByRole("button", { name: S.library.clearFilters }));
  await user.selectOptions(select(text.timeFilter), "today");
  expect(cards()).toEqual(["Beta"]);
  await user.selectOptions(select(text.timeFilter), "");
  await user.selectOptions(select(text.sort), "name");
  expect(cards()).toEqual(["Alpha", "Beta", "Gamma"]);
  await user.selectOptions(select(text.sort), "created");
  expect(cards()).toEqual(["Alpha", "Gamma", "Beta"]);
});

it("lists recent sessions that belong to a project, with their actions", async () => {
  const { session, user } = await openPage();
  const sessions = within(main().getByRole("region", { name: S.library.recentSessions }));
  expect(sessions.getAllByRole("listitem")).toHaveLength(1);
  expect(sessions.getByText("Beta")).toBeTruthy();
  await user.click(sessions.getByRole("button", { name: S.library.actions("Read the tables") }));
  expect((await screen.findAllByRole("menuitem")).map((item) => item.getAttribute("href")))
    .toEqual([sessionPath(session.id), sessionContinuePath(session.id), projectPath("beta")]);
});

it("previews a project in the list view, remembers the view and drops filters it cannot show", async () => {
  const { user } = await openPage();
  await user.selectOptions(select(text.agentFilter), "ada");
  await user.click(main().getByRole("radio", { name: S.library.list }));
  const row = (name: string) => main().getByRole("button", { name: new RegExp(`^${name}`) });
  // The agent filter has no control here, so it no longer hides Alpha and Beta.
  expect(row("Beta").getAttribute("aria-pressed")).toBe("true");
  const preview = within(main().getByRole("complementary", { name: text.preview }));
  expect(preview.getByRole("heading", { name: "Beta", level: 2 })).toBeTruthy();
  await user.click(row("Gamma"));
  expect(preview.getByRole("heading", { name: "Gamma", level: 2 })).toBeTruthy();
  expect(preview.getByRole("link", { name: "Ada" })).toBeTruthy();
  expect(preview.getByRole("link", { name: S.projects.open }).getAttribute("href")).toBe(projectPath("gamma"));
  await user.type(main().getByRole("searchbox", { name: text.search }), "tides");
  expect(preview.getByRole("heading", { name: "Beta", level: 2 })).toBeTruthy();
  cleanup();
  render(createElement(App));
  expect(await main().findByRole("complementary", { name: text.preview })).toBeTruthy();
});

it("invites the first project, but does not call a failed load empty", async () => {
  const bridge = await installFakeBridge();
  history.replaceState(null, "", "#/projects");
  render(createElement(App));
  await main().findByText(S.home.noProjects);
  expect(main().getByRole("link", { name: S.home.newProject }).getAttribute("href")).toBe(NEW_PROJECT_ROUTE);
  cleanup();
  bridge.projects.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  await waitFor(() => expect(main().getByRole("alert").textContent).toBe(S.projects.loadError));
  expect(main().queryByText(S.home.noProjects)).toBeNull();
});

it("keeps showing projects when sessions cannot be loaded", async () => {
  const bridge = await installFakeBridge([savedAgent()], [{ type: "other", name: "Plan" }]);
  bridge.sessions.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  history.replaceState(null, "", "#/projects");
  render(createElement(App));
  expect(await main().findByRole("heading", { name: "Plan", level: 3 })).toBeTruthy();
  const sessions = within(main().getByRole("region", { name: S.library.recentSessions }));
  expect((await sessions.findByRole("alert")).textContent).toBe(S.sessions.listError);
  await userEvent.setup().click(sessions.getByRole("button", { name: S.common.retry }));
  expect(await sessions.findByText(text.noSessions)).toBeTruthy();
});
