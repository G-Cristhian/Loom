// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScheduleStatus } from "../src/schedules/schedule.js";
import type { SessionSummary } from "../src/sessions/session.js";
import { savedAgent } from "./agent-fixtures.js";
import { scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { pausedWorkflowRun, workflowInput, workflowRun } from "./workflow-fixtures.js";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { nextVisit } from "../ui/src/lib/last-visit";
import { VISIT_KEY } from "../ui/src/lib/storage-keys";
import { COVER_TOPICS, coverLabel } from "../src/agents/agent-covers.js";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { chooseCreate, GREETING, installFakeBridge, navLink, openSection } from "./fake-bridge.js";

beforeEach(async () => {
  await installFakeBridge();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

it("guides a new user through three steps and opens New Agent", async () => {
  const user = userEvent.setup();
  render(createElement(App));
  const nav = within(screen.getByRole("navigation"));
  expect(nav.getByRole("link", { name: S.nav.home }).getAttribute("aria-current")).toBe("page");
  expect(nav.getByRole("link", { name: S.nav.agents }).getAttribute("href")).toBe("#/agents");
  expect(nav.getByRole("link", { name: S.nav.projects }).getAttribute("href")).toBe("#/projects");

  const guide = within(await screen.findByRole("region", { name: S.home.start.title }));
  expect(
    guide.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    [S.home.start.agent, "#/agents/new"],
    [S.home.start.project, "#/projects/new"],
    [S.home.start.session, "#/sessions/new"],
  ]);
  for (const name of [
    S.home.overview,
    S.home.yourWork,
    S.home.comingUp,
    S.home.recentlyFinished.title,
  ])
    expect(screen.queryByRole("region", { name })).toBeNull();
  await chooseCreate(user, S.home.newAgent);
  expect(screen.getByRole("heading", { name: S.builder.templatePicker.title })).toBeTruthy();
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
});

it("greets the user by first name and time of day, and links to every list", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 14, 0));
  const bridge = await installFakeBridge();
  await bridge.profileStore.save({ displayName: "Grace Hopper" });
  bridge.sessions.list.mockResolvedValue({ ok: true, value: [sessionItem("chat", hoursAgo(1))] });
  render(createElement(App));
  expect(
    await screen.findByRole("heading", { name: "Good afternoon, Grace", level: 1 }),
  ).toBeTruthy();
  await waitFor(() => expect(rowTexts(S.home.recentSessions)[0][0]).toBe("chat"));
  for (const [name, href] of [
    [S.home.counted(S.nav.projects, 0), "#/projects"],
    [S.home.recentSessions, "#/sessions"],
    [S.home.viewSchedule, "#/schedules"],
    [S.home.stats.usage, "#/usage"],
  ]) {
    expect(screen.getAllByRole("link", { name }).at(-1)!.getAttribute("href")).toBe(href);
  }
  expect(screen.getByText(S.home.noProjects)).toBeTruthy();
  expect(await screen.findByText(S.home.noSchedules)).toBeTruthy();
});

it("greets without a name when the profile has none, only on Home", async () => {
  render(createElement(App));
  expect(await screen.findByRole("heading", { name: GREETING, level: 1 })).toBeTruthy();
  await userEvent.setup().click(navLink(S.nav.agents));
  expect(screen.queryByRole("heading", { name: GREETING })).toBeNull();
});

it("offers every kind of new item in the Create menu, on any page", async () => {
  history.replaceState(null, "", "#/files");
  const user = userEvent.setup();
  render(createElement(App));
  await user.click(screen.getByRole("button", { name: S.nav.create }));
  expect(
    (await screen.findAllByRole("menuitem")).map((item) => [
      item.textContent,
      item.getAttribute("href"),
    ]),
  ).toEqual([
    [S.home.newAgent, "#/agents/new"],
    [S.home.newProject, "#/projects/new"],
    [S.home.newTeam, "#/teams/new"],
    [S.home.newSession, "#/sessions/new"],
    [S.home.newSchedule, "#/schedules/new"],
    [S.home.newWorkflow, "#/workflows/new"],
  ]);
});

const panel = (name: string) =>
  within(within(screen.getByRole("main")).getByRole("region", { name }));
const rowTexts = (name: string) =>
  panel(name)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
const stat = (label: string) =>
  [...panel(S.home.overview).getByText(label).closest("div")!.querySelectorAll("dd, dd > span")]
    .filter((element) => !element.querySelector("span"))
    .map((element) => element.textContent);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const sessionItem = (
  id: string,
  updatedAt: string,
  changes: Partial<SessionSummary> = {},
  failed = false,
): SessionSummary => ({
  id,
  title: id,
  agentId: "ada",
  agentName: "Ada",
  createdAt: updatedAt,
  updatedAt,
  preview: "",
  runs: [{ started: updatedAt, failed }],
  ...changes,
});

it("shows saved items and follows a session while it runs", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 14, 0));
  const bridge = await installFakeBridge([savedAgent()], [{ type: "code", name: "Loom" }]);
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      sessionItem("oldest", hoursAgo(72)),
      sessionItem("older", hoursAgo(24), { projectId: "loom" }),
      sessionItem("broken", hoursAgo(3), {}, true),
      sessionItem("newest", hoursAgo(2), { projectId: "loom" }),
    ],
  });
  render(createElement(App));
  await waitFor(() =>
    expect(rowTexts(S.home.recentSessions)).toEqual([
      ["newest", "Ada", S.home.completed, "2h ago", S.home.actions.continue],
      ["broken", "Ada", S.home.failed, "3h ago", ""],
      ["older", "Ada", S.home.completed, "yesterday", S.home.actions.continue],
      ["oldest", "Ada", S.home.completed, "Jan 2", S.home.actions.continue],
    ]),
  );
  expect(
    screen
      .getByRole("link", { name: S.home.actions.label(S.home.actions.continue, "newest") })
      .getAttribute("href"),
  ).toBe("#/sessions/newest/continue");
  await waitFor(() =>
    expect(rowTexts(S.nav.projects)).toEqual([
      ["Loom", S.types.code, "0 agents", "2 sessions", "Active just now"],
    ]),
  );
  await waitFor(() =>
    expect(stat(S.home.stats.working)).toEqual(["0", "0 of 1", S.home.stats.workingNote]),
  );

  act(() => bridge.emitSession({ sessionId: "older", type: "started" }));
  expect(rowTexts(S.home.recentSessions)[0]).toEqual([
    "older",
    "Ada",
    S.home.inProgress,
    "yesterday",
    "",
  ]);
  expect(stat(S.home.stats.working)).toEqual(["1", "1 of 1", S.home.stats.workingNote]);
  await waitFor(() => expect(bridge.sessions.list).toHaveBeenCalledTimes(2));
  act(() => bridge.emitSession({ sessionId: "older", type: "error", code: "failed" }));
  expect(rowTexts(S.home.recentSessions)[2][2]).toBe(S.home.failed);
  expect(stat(S.home.stats.working)[0]).toBe("0");
});

it("groups the next scheduled runs by day, counts today's and refreshes them", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 9, 0));
  const bridge = await installFakeBridge([savedAgent()]);
  bridge.sessions.list.mockResolvedValue({ ok: true, value: [sessionItem("chat", hoursAgo(1))] });
  const names = ["Later", "Sooner", "Skipping", "Off"];
  const hours: Record<string, number> = { Later: 8, Sooner: 11, Skipping: 12, Off: 13 };
  for (const name of names)
    await bridge.scheduleStore.create(
      scheduleInput({
        name,
        enabled: name !== "Off",
        trigger: { kind: "cron", expression: `0 ${hours[name]} * * *` },
      }),
    );
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour).toISOString();
  const runs: Record<string, ScheduleStatus> = {
    later: { running: false, nextRun: at(6, 8) },
    sooner: { running: false, nextRun: at(5, 11) },
    skipping: { running: false, nextRun: at(5, 12), skippedRun: at(5, 12) },
  };
  bridge.schedules.status.mockImplementation(async (id) => ({ ok: true, value: runs[id] }));
  render(createElement(App));
  const days = () =>
    panel(S.home.comingUp)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => [
        heading.textContent,
        within(heading.parentElement!)
          .getAllByRole("listitem")
          .map((item) => item.querySelector("a")!.textContent),
      ]);
  await waitFor(() =>
    expect(days()).toEqual([
      [S.home.today, ["Sooner with Ada", "Skipping with Ada"]],
      [S.home.tomorrow, ["Later with Ada"]],
    ]),
  );
  expect(panel(S.home.comingUp).getAllByText(S.home.skipped)).toHaveLength(1);
  expect(stat(S.home.stats.scheduled)[0]).toBe("1");
  expect(bridge.schedules.status).not.toHaveBeenCalledWith("off");
  vi.setSystemTime(new Date(2026, 0, 5, 11, 30));
  runs.sooner = { running: false, nextRun: at(6, 11) };
  act(() => bridge.emitRunsChanged("sooner"));
  await waitFor(() =>
    expect(days()).toEqual([
      [S.home.today, ["Skipping with Ada"]],
      [S.home.tomorrow, ["Later with Ada", "Sooner with Ada"]],
    ]),
  );
  expect(stat(S.home.stats.scheduled)).toEqual(["0", S.home.stats.scheduledNone]);
});

it("counts every run left today and compares finished work with the same time yesterday", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 21, 0));
  const bridge = await installFakeBridge([savedAgent()]);
  await bridge.scheduleStore.create(
    scheduleInput({ name: "Often", trigger: { kind: "cron", expression: "*/30 * * * *" } }),
  );
  bridge.schedules.status.mockResolvedValue({
    ok: true,
    value: {
      running: false,
      nextRun: new Date(2026, 0, 5, 21, 30).toISOString(),
      skippedRun: new Date(2026, 0, 5, 21, 30).toISOString(),
    },
  });
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      sessionItem("today", hoursAgo(1)),
      sessionItem("late", hoursAgo(23)),
      sessionItem("early", hoursAgo(25)),
    ],
  });
  render(createElement(App));
  await waitFor(() => expect(stat(S.home.stats.scheduled)[0]).toBe("4"));
  expect(stat(S.home.stats.scheduled)[1]).toMatch(/^10:00/);
  await waitFor(() =>
    expect(stat(S.home.stats.finished)).toEqual(["1", "0", S.home.stats.finishedNote]),
  );
});

it("orders projects by their sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 1, 12, 0));
  const bridge = await installFakeBridge(
    [savedAgent()],
    ["Alpha", "Beta", "Gamma", "Delta"].map((name) => ({ type: "code" as const, name })),
  );
  vi.setSystemTime(new Date(2026, 0, 20, 12, 0));
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: [sessionItem("work", hoursAgo(3), { projectId: "delta" })],
  });
  render(createElement(App));
  await waitFor(() =>
    expect(rowTexts(S.nav.projects)[0]).toEqual([
      "Delta",
      S.types.code,
      "0 agents",
      "1 session",
      "Active 3h ago",
    ]),
  );
});

const attention = () => screen.queryByRole("region", { name: S.home.attention.title });
const attentionRows = () =>
  within(attention()!)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );

it("lists waiting work, then failures, and clears them when they are resolved", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 14, 0));
  const bridge = await installFakeBridge([savedAgent()]);
  for (const name of ["Nightly", "Export", "Recovered", "Off"])
    await bridge.scheduleStore.create(scheduleInput({ name, enabled: name !== "Off" }));
  for (const name of ["Release", "Publish"])
    await bridge.workflowStore.create(workflowInput({ name }));
  await bridge.scheduleStore.create(
    scheduleInput({ name: "Inbox", trigger: { kind: "watch", folder: process.cwd() } }),
  );
  bridge.schedules.status.mockImplementation(async (id) => ({
    ok: true,
    value: { running: false, ...(id === "inbox" ? { watchError: "Folder not found" } : {}) },
  }));
  const failedRun = scheduleRun({
    status: "failed",
    startedAt: hoursAgo(2),
    error: "Timed out",
    response: undefined,
    sessionId: "nightly-session",
  });
  const scheduleRuns: Record<string, ReturnType<typeof scheduleRun>[]> = {
    nightly: [scheduleRun({ status: "skipped", startedAt: hoursAgo(1) }), failedRun],
    export: [scheduleRun({ startedAt: hoursAgo(4), webhookError: "HTTP 500" })],
    recovered: [scheduleRun({ startedAt: hoursAgo(1) }), failedRun],
    off: [failedRun],
  };
  bridge.schedules.listRuns.mockImplementation(async (id) => ({
    ok: true,
    value: scheduleRuns[id] ?? [],
  }));
  const broken = workflowRun({ status: "failed", startedAt: hoursAgo(3) });
  broken.steps[0] = { ...broken.steps[0], status: "failed", error: "Step broke" };
  bridge.workflows.listRuns.mockImplementation(async (id) => ({
    ok: true,
    value: [id === "release" ? { ...pausedWorkflowRun(), startedAt: hoursAgo(200) } : broken],
  }));
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      sessionItem("chat", hoursAgo(1), {}, true),
      sessionItem("nightly-session", hoursAgo(2), {}, true),
      sessionItem("fine", hoursAgo(1)),
      sessionItem("ancient", hoursAgo(24 * 8), {}, true),
    ],
  });
  render(createElement(App));
  const { attention: words } = S.home;
  await waitFor(() =>
    expect(attentionRows()).toEqual([
      [
        "Release",
        words.workflowPaused + "Full reply",
        "Dec 28, 2025",
        S.home.actions.continue + S.home.actions.stop,
      ],
      ["Inbox", words.watchFailed + "Folder not found", words.now, ""],
      ["chat", words.sessionFailed + "With Ada", "1h ago", ""],
      ["Nightly", words.scheduleFailed + "Timed out", "2h ago", S.home.actions.runNow],
      ["Publish", words.workflowFailed + "Step broke", "3h ago", ""],
    ]),
  );
  expect(
    within(attention()!).getByRole("heading", { name: S.home.counted(words.title, 6) }),
  ).toBeTruthy();
  expect(within(attention()!).getByText(words.more(1))).toBeTruthy();
  expect(within(attention()!).getByRole("link", { name: "Release" }).getAttribute("href")).toBe(
    "#/workflows/release",
  );

  act(() => bridge.emitWorkflowRunChanged({ workflowId: "release", run: workflowRun() }));
  act(() => bridge.emitSession({ sessionId: "chat", type: "started" }));
  scheduleRuns.nightly = [scheduleRun({ id: "run-two", startedAt: hoursAgo(0) }), failedRun];
  act(() => bridge.emitRunsChanged("nightly"));
  await waitFor(() =>
    expect(attentionRows().map(([name]) => name)).toEqual(["Inbox", "Publish", "Export"]),
  );
});

it("hides Needs attention when nothing is wrong, and says when it could not check", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  await bridge.workflowStore.create(workflowInput());
  const { unmount } = render(createElement(App));
  await waitFor(() => expect(bridge.workflows.listRuns).toHaveBeenCalled());
  await act(async () => {
    await Promise.all(bridge.workflows.listRuns.mock.results.map(({ value }) => value));
  });
  expect(attention()).toBeNull();
  unmount();
  bridge.workflows.listRuns.mockResolvedValue({ ok: false, code: "storage" });
  render(createElement(App));
  expect(await screen.findByText(S.home.attention.loadError)).toBeTruthy();
});

it("continues or stops a paused workflow and retries a failed schedule from Home", async () => {
  const user = userEvent.setup();
  const bridge = await installFakeBridge([savedAgent()]);
  await bridge.workflowStore.create(workflowInput({ name: "Release" }));
  await bridge.scheduleStore.create(scheduleInput({ name: "Nightly" }));
  const paused = { ...pausedWorkflowRun(), startedAt: hoursAgo(1) };
  bridge.workflows.listRuns.mockResolvedValue({ ok: true, value: [paused] });
  bridge.schedules.listRuns.mockResolvedValue({
    ok: true,
    value: [
      scheduleRun({
        status: "failed",
        startedAt: hoursAgo(2),
        error: "Timed out",
        response: undefined,
      }),
    ],
  });
  bridge.schedules.status.mockResolvedValue({ ok: true, value: { running: false } });
  render(createElement(App));
  const { actions } = S.home;
  const action = (label: string, name: string) =>
    within(attention()!).findByRole("button", { name: actions.label(label, name) });
  await screen.findByRole("region", { name: S.home.attention.title });

  bridge.workflows.stopRun.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "notPaused" },
  });
  await user.click(await action(actions.stop, "Release"));
  expect((await within(attention()!).findByRole("alert")).textContent).toBe(
    S.workflows.runReasons.notPaused,
  );
  bridge.workflows.continueRun.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(await action(actions.continue, "Release"));
  expect((await within(attention()!).findByRole("alert")).textContent).toBe(
    S.workflows.reviewError,
  );
  bridge.workflows.continueRun.mockResolvedValueOnce({ ok: true, value: { ok: true } });
  await user.click(await action(actions.continue, "Release"));
  expect(bridge.workflows.continueRun).toHaveBeenLastCalledWith("release", paused.id);
  await waitFor(() => expect(within(attention()!).queryByRole("alert")).toBeNull());

  bridge.schedules.runNow.mockResolvedValueOnce({ ok: true, value: { ok: true } });
  bridge.schedules.status.mockResolvedValue({ ok: true, value: { running: true } });
  await user.click(await action(actions.runNow, "Nightly"));
  expect(bridge.schedules.runNow).toHaveBeenCalledExactlyOnceWith("nightly");
  await waitFor(async () =>
    expect(((await action(actions.runNow, "Nightly")) as HTMLButtonElement).disabled).toBe(true),
  );
});

it("runs and skips an upcoming schedule from Home", async () => {
  const user = userEvent.setup();
  const bridge = await installFakeBridge([savedAgent()]);
  await bridge.scheduleStore.create(scheduleInput({ name: "Nightly" }));
  const nextRun = hoursAgo(-1);
  bridge.schedules.status.mockResolvedValue({ ok: true, value: { running: false, nextRun } });
  render(createElement(App));
  const { actions } = S.home;
  bridge.schedules.runNow.mockResolvedValueOnce({
    ok: true,
    value: { ok: false, reason: "alreadyRunning" },
  });
  await user.click(
    await screen.findByRole("button", { name: actions.label(actions.runNow, "Nightly") }),
  );
  expect((await screen.findByRole("alert")).textContent).toBe(S.schedules.controls.alreadyRunning);
  bridge.schedules.skipNext.mockResolvedValueOnce({ ok: true, value: { ok: true, slot: nextRun } });
  bridge.schedules.status.mockResolvedValue({
    ok: true,
    value: { running: false, nextRun, skippedRun: nextRun },
  });
  await user.click(screen.getByRole("button", { name: actions.label(actions.skip, "Nightly") }));
  expect(bridge.schedules.skipNext).toHaveBeenCalledExactlyOnceWith("nightly", nextRun);
  expect(await screen.findByText(S.home.skipped)).toBeTruthy();
  expect(screen.queryByRole("button", { name: actions.label(actions.skip, "Nightly") })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("marks what finished since the last visit and adds up the week's usage", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 5, 14, 0));
  localStorage.setItem(
    VISIT_KEY,
    JSON.stringify({ started: Date.now() - 6 * 3_600_000, seen: Date.now() - 5 * 3_600_000 }),
  );
  const bridge = await installFakeBridge([savedAgent()]);
  await bridge.scheduleStore.create(scheduleInput({ name: "Hourly" }));
  await bridge.workflowStore.create(workflowInput({ name: "Release" }));
  bridge.schedules.listRuns.mockResolvedValue({
    ok: true,
    value: [
      scheduleRun({ id: "b", startedAt: hoursAgo(1), sessionId: "hourly-session" }),
      scheduleRun({ id: "a", startedAt: hoursAgo(2) }),
    ],
  });
  bridge.workflows.listRuns.mockResolvedValue({
    ok: true,
    value: [workflowRun({ status: "done", startedAt: hoursAgo(4), finishedAt: hoursAgo(3) })],
  });
  const usage = (estimatedCost?: number) => ({
    tokensIn: 1_000,
    tokensOut: 500,
    model: "sample",
    ...(estimatedCost === undefined ? {} : { estimatedCost }),
  });
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      sessionItem("hourly-session", hoursAgo(1), { usage: usage(1.5) }),
      sessionItem("seen", hoursAgo(6), { usage: usage() }),
      sessionItem("broken", hoursAgo(2), {}, true),
      sessionItem("last-month", hoursAgo(24 * 20), { usage: usage(40) }),
    ],
  });
  render(createElement(App));
  const { recentlyFinished: words, stats } = S.home;
  await waitFor(() =>
    expect(rowTexts(words.title).map((cells) => cells.map((cell) => cell!.trim()))).toEqual([
      ["Hourly", `${words.new} 1h ago`],
      ["Release", `${words.new} 3h ago`],
      ["seen", "6h ago"],
      ["last-month", "Dec 16, 2025"],
    ]),
  );
  expect(panel(words.title).getByText(words.since("5h ago", 3))).toBeTruthy();
  expect(panel(words.title).getByRole("link", { name: "Hourly" }).getAttribute("href")).toBe(
    "#/sessions/hourly-session",
  );
  expect(stat(stats.finished)).toEqual(["4", "+4", stats.finishedNote]);
  expect(stat(stats.usage)).toEqual(["3K", stats.usageAtLeast("$1.50"), stats.usageNote]);
});

it("starts a new visit only after half an hour away", () => {
  const minute = 60_000;
  const first = nextVisit(undefined, 0);
  expect(first).toEqual({ started: 0, seen: 0 });
  const same = nextVisit(first, 29 * minute);
  expect(same).toEqual({ started: 0, seen: 29 * minute });
  const second = nextVisit(same, 59 * minute);
  expect(second).toEqual({ since: 29 * minute, started: 59 * minute, seen: 59 * minute });
  expect(nextVisit(second, 60 * minute)).toEqual({ ...second, seen: 60 * minute });
});

it("reports sessions and schedules that cannot be loaded without showing a count", async () => {
  const bridge = await installFakeBridge();
  bridge.sessions.list.mockResolvedValue({ ok: false, code: "storage" });
  bridge.schedules.list.mockResolvedValue({ ok: false, code: "storage" });
  render(createElement(App));
  expect(await screen.findByText(S.home.sessionsError)).toBeTruthy();
  expect(await screen.findByText(S.home.schedulesError)).toBeTruthy();
  for (const label of [S.home.stats.finished, S.home.stats.usage])
    expect(stat(label)[0]).toBe(S.home.stats.unavailable);
  expect(screen.queryByRole("region", { name: S.home.start.title })).toBeNull();
  expect(stat(S.home.stats.scheduled)[0]).toBe(S.home.stats.unavailable);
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
  collect(Object.values(COVER_TOPICS).flat().map(coverLabel));
  collect(["1"]);
  collect(["0", "$0.00", S.home.stats.countOf(0, 0), S.home.counted(S.nav.projects, 0)]);
  function checkWording() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let text;
    while ((text = walker.nextNode())) {
      if (text.parentElement?.tagName === "TEXTAREA") continue;
      const value = text.textContent?.trim();
      if (value) expect(wording.has(value), value).toBe(true);
    }
    for (const element of document.body.querySelectorAll(
      "[aria-label], [title], [alt], [placeholder]",
    )) {
      for (const attribute of ["aria-label", "title", "alt", "placeholder"]) {
        const value = element.getAttribute(attribute);
        if (value) expect(wording.has(value), value).toBe(true);
      }
    }
  }
  const user = userEvent.setup();
  render(createElement(App));
  checkWording();
  await chooseCreate(user, S.home.newAgent);
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  await user.click(screen.getByRole("button", { name: S.builder.save }));
  checkWording();
  for (const name of ["memory", "skills", "tools", "helpers", "guardrails", "preview"] as const)
    await openSection(user, name);
  checkWording();
  await user.click(screen.getByRole("button", { name: S.identity.changeCover }));
  checkWording();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: S.harness.templates.coding }));
  await user.click(screen.getByRole("button", { name: S.harness.templates.study }));
  checkWording();
});

it("loads saved agents from the bridge on startup", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  render(createElement(App));
  expect(await screen.findByText(S.home.start.done)).toBeTruthy();
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows an empty library and a short message when the first load fails", async () => {
  const bridge = await installFakeBridge();
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect((await screen.findByRole("alert")).textContent).toBe(S.library.loadError);
  await waitFor(() => expect(bridge.sessions.list).toHaveBeenCalled());
  expect(screen.queryByText(S.home.start.title)).toBeNull();
  expect(bridge.save).not.toHaveBeenCalled();
});
