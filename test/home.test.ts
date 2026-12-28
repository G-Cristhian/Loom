// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { ScheduleStatus } from "../src/schedules/schedule.js";
import type { SessionSummary } from "../src/sessions/session.js";
import { savedAgent } from "./agent-fixtures.js";
import { scheduleInput } from "./schedule-fixtures.js";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";

beforeEach(async () => { await installFakeBridge(); });

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

it("shows both home sections with creation links and opens New Agent", async () => {
  const user = userEvent.setup();
  render(createElement(App));
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getByRole("link", { name: S.nav.home }).getAttribute("aria-current")).toBe("page");
  expect(nav.getByRole("link", { name: S.nav.agents }).getAttribute("href")).toBe("#/agents");
  expect(nav.getByRole("link", { name: S.nav.projects }).getAttribute("href")).toBe("#/projects");

  const agents = within(screen.getByRole("region", { name: S.nav.agentLibrary }));
  const projects = within(screen.getByRole("region", { name: S.nav.projects }));
  expect(agents.getByRole("heading", { name: S.nav.agentLibrary })).toBeTruthy();
  expect(projects.getByRole("heading", { name: S.nav.projects })).toBeTruthy();
  expect(agents.getByText(S.home.noAgents)).toBeTruthy();
  expect(projects.getByText(S.home.noProjects)).toBeTruthy();

  expect(projects.getByRole("link", { name: S.home.newProject }).getAttribute("href")).toBe("#/new-project");
  await user.click(agents.getByRole("link", { name: S.home.newAgent }));
  expect(screen.getByRole("heading", { name: S.builder.templatePicker.title })).toBeTruthy();
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
});

it("greets the user by first name and links to every list", async () => {
  const bridge = await installFakeBridge();
  await bridge.profileStore.save({ displayName: "Grace Hopper" });
  render(createElement(App));
  expect(await screen.findByRole("heading", { name: "Welcome, Grace", level: 1 })).toBeTruthy();
  for (const [name, href] of [[S.home.viewAllAgents, "#/agents"], [S.home.viewAllProjects, "#/projects"],
    [S.home.viewAllTeams, "#/teams"], [S.home.viewAllSessions, "#/sessions"]]) {
    expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(href);
  }
  expect(await screen.findByText(S.home.noSessions)).toBeTruthy();
  expect(await screen.findByText(S.home.noSchedules)).toBeTruthy();
});

it("welcomes without a name when the profile has none", async () => {
  render(createElement(App));
  expect(await screen.findByRole("heading", { name: S.home.welcome, level: 1 })).toBeTruthy();
});

const panel = (name: string) => within(within(screen.getByRole("main")).getByRole("region", { name }));
const rowTexts = (name: string) => panel(name).getAllByRole("row").slice(1)
  .map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent));
const sessionItem = (id: string, updatedAt: string, failed = false): SessionSummary => ({
  id, title: id, agentId: "ada", agentName: "Ada", createdAt: updatedAt, updatedAt, preview: "", runs: [{ started: updatedAt, failed }],
});

it("shows saved items and follows a session while it runs", async () => {
  const bridge = await installFakeBridge([savedAgent()], [{ type: "code", name: "Loom" }],
    [{ name: "Product", type: "writing", members: [] }]);
  bridge.sessions.list.mockResolvedValue({ ok: true, value: [
    sessionItem("oldest", "2026-01-01T00:00:00.000Z"), sessionItem("older", "2026-01-02T00:00:00.000Z"),
    sessionItem("broken", "2026-01-03T00:00:00.000Z", true), sessionItem("newest", "2026-01-04T00:00:00.000Z"),
  ] });
  render(createElement(App));
  await waitFor(() => expect(rowTexts(S.home.recentSessions)).toEqual([
    ["newest", "Ada", S.home.completed], ["broken", "Ada", S.home.failed], ["older", "Ada", S.home.completed],
  ]));
  await waitFor(() => expect(rowTexts(S.nav.projects)).toEqual([["Loom", S.types.code, "0", S.home.today]]));
  await waitFor(() => expect(rowTexts(S.nav.teams)).toEqual([["Product", "0", S.types.writing]]));
  const agentStatus = () => rowTexts(S.nav.agentLibrary)[0].at(-1);
  await waitFor(() => expect(agentStatus()).toBe(S.home.ready));
  expect(panel(S.nav.agentLibrary).getByRole("link", { name: "Ada" }).getAttribute("href")).toBe("#/agents/ada");

  act(() => bridge.emitSession({ sessionId: "newest", type: "started" }));
  expect(rowTexts(S.home.recentSessions)[0].at(-1)).toBe(S.home.inProgress);
  expect(agentStatus()).toBe(S.home.working);
  await waitFor(() => expect(bridge.sessions.list).toHaveBeenCalledTimes(2));
  act(() => bridge.emitSession({ sessionId: "newest", type: "error", code: "failed" }));
  expect(rowTexts(S.home.recentSessions)[0].at(-1)).toBe(S.home.failed);
  expect(agentStatus()).toBe(S.home.ready);
});

it("lists the next scheduled runs soonest first and refreshes them", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  const names = ["Later", "Sooner", "Skipping", "Off"];
  for (const name of names) await bridge.scheduleStore.create(scheduleInput({ name, enabled: name !== "Off" }));
  const runs: Record<string, ScheduleStatus> = {
    later: { running: false, nextRun: "2099-01-03T12:00:00.000Z" },
    sooner: { running: false, nextRun: "2099-01-01T12:00:00.000Z" },
    skipping: { running: false, nextRun: "2099-01-02T12:00:00.000Z", skippedRun: "2099-01-02T12:00:00.000Z" },
  };
  bridge.schedules.status.mockImplementation(async (id) => ({ ok: true, value: runs[id] }));
  render(createElement(App));
  const tasks = () => rowTexts(S.home.upcomingSchedules).map((cells) => cells.slice(1));
  await waitFor(() => expect(tasks()).toEqual([
    ["Sooner with Ada", S.home.enabled], ["Skipping with Ada", S.home.skipped], ["Later with Ada", S.home.enabled],
  ]));
  expect(bridge.schedules.status).not.toHaveBeenCalledWith("off");
  runs.sooner = { running: false, nextRun: "2099-01-04T12:00:00.000Z" };
  act(() => bridge.emitRunsChanged("sooner"));
  await waitFor(() => expect(tasks().at(-1)).toEqual(["Sooner with Ada", S.home.enabled]));
});

it("reports sessions and schedules that cannot be loaded", async () => {
  const bridge = await installFakeBridge();
  bridge.sessions.list.mockResolvedValue({ ok: false, code: "storage" });
  bridge.schedules.list.mockResolvedValue({ ok: false, code: "storage" });
  render(createElement(App));
  expect(await screen.findByText(S.home.sessionsError)).toBeTruthy();
  expect(await screen.findByText(S.home.schedulesError)).toBeTruthy();
});

it("opens the builder from its hash and follows links from a clean draft without confirmation", async () => {
  history.replaceState(null, "", NEW_AGENT_ROUTE);
  const user = userEvent.setup();
  render(createElement(App));
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  expect(screen.getByRole("heading", { name: S.builder.title })).toBeTruthy();
  await user.click(screen.getByRole("link", { name: S.nav.projects }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("heading", { name: S.builder.title })).toBeNull();
  expect(screen.getByText(S.home.noProjects)).toBeTruthy();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(screen.queryByText(S.home.noProjects)).toBeNull();
});

it("renders home and builder wording, labels, placeholders, and errors from strings.ts", async () => {
  const wording = new Set<string>();
  function collect(value: unknown) {
    if (typeof value === "string") wording.add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  }
  collect(S);
  function checkWording() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text;
    while ((text = walker.nextNode())) {
      // User-editable values are content, including the generated Markdown config.
      if (text.parentElement?.tagName === "TEXTAREA") continue;
      const value = text.textContent?.trim();
      if (value) expect(wording.has(value), value).toBe(true);
    }
    for (const element of document.body.querySelectorAll("[aria-label], [title], [alt], [placeholder]")) {
      for (const attribute of ["aria-label", "title", "alt", "placeholder"]) {
        const value = element.getAttribute(attribute);
        if (value) expect(wording.has(value), value).toBe(true);
      }
    }
  }
  const user = userEvent.setup();
  render(createElement(App));
  checkWording();
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  await user.click(screen.getByRole("button", { name: S.builder.save }));
  checkWording();
  const nav = within(screen.getByRole("tablist", { name: S.builder.navigation }));
  for (const label of Object.values(S.builder.sections)) {
    await user.click(nav.getByRole("tab", { name: label }));
    checkWording();
  }
  await user.click(nav.getByRole("tab", { name: S.builder.sections.harness }));
  await user.click(screen.getByRole("button", { name: S.harness.templates.coding }));
  await user.click(screen.getByRole("button", { name: S.harness.templates.study }));
  checkWording();
});

it("loads saved agents from the bridge on startup", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  render(createElement(App));
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows an empty library and a short message when the first load fails", async () => {
  const bridge = await installFakeBridge();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect((await screen.findByRole("alert")).textContent).toBe(S.library.loadError);
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(bridge.save).not.toHaveBeenCalled();
});
