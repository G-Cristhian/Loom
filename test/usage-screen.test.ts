// @vitest-environment jsdom
import { createElement, StrictMode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { UsageScreen } from "../ui/src/usage/usage-screen";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { usageDay, usageNow, usageSession } from "./usage-fixtures.js";

let f: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => {
  f = await installFakeBridge();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(usageNow);
  f.sessions.list.mockResolvedValue({ ok: true, value: [] });
  f.list.mockResolvedValue({ ok: true, value: [savedAgent()] });
  f.projects.list.mockResolvedValue({
    ok: true,
    value: [
      {
        id: "app",
        name: "Current project",
        type: "code",
        additionalContext: "",
        agents: [],
        contextFiles: [],
        createdAt: new Date(usageNow).toISOString(),
      },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

function usageProps() {
  return {
    agents: [savedAgent()],
    projects: [
      {
        id: "app",
        name: "Current project",
        type: "code" as const,
        additionalContext: "",
        agents: [],
        contextFiles: [],
        createdAt: new Date(usageNow).toISOString(),
      },
    ],
    loadingResources: false,
    resourcesError: false,
    onRetryResources: vi.fn(),
  };
}

function figure(label: string) {
  return screen.getAllByText(label).find((element) => element.tagName === "DT")?.nextElementSibling
    ?.textContent;
}

it("defaults to 30 days and changes figures through all periods with keyboard accessible buttons", async () => {
  const user = userEvent.setup();
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [0, 2, 10, 40].map((days, index) =>
      usageSession({
        id: `session-${index}`,
        updatedAt: new Date(usageNow - days * usageDay).toISOString(),
        usage: { tokensIn: 100, tokensOut: 20, model: "fixture-model", estimatedCost: 0.1 },
      }),
    ),
  });
  render(createElement(UsageScreen, usageProps()));
  await screen.findByRole("table", { name: S.usage.byAgent });
  const selector = within(screen.getByRole("group", { name: S.usage.period }));
  expect(selector.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect([
    figure("Estimated cost"),
    figure("Tokens in"),
    figure("Tokens out"),
    figure("Sessions"),
  ]).toEqual(["$0.30", "300", "60", "3"]);
  const today = selector.getByRole("button", { name: "Today" });
  today.focus();
  await user.keyboard("{Enter}");
  expect(today.getAttribute("aria-pressed")).toBe("true");
  expect(selector.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  expect([
    figure("Estimated cost"),
    figure("Tokens in"),
    figure("Tokens out"),
    figure("Sessions"),
  ]).toEqual(["$0.10", "100", "20", "1"]);
  await user.click(selector.getByRole("button", { name: "Last 7 days" }));
  expect(figure("Sessions")).toBe("2");
  await user.click(selector.getByRole("button", { name: "All time" }));
  expect([
    figure("Estimated cost"),
    figure("Tokens in"),
    figure("Tokens out"),
    figure("Sessions"),
  ]).toEqual(["$0.40", "400", "80", "4"]);
  expect(f.sessions.list).toHaveBeenCalledOnce();
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.sessions.send).not.toHaveBeenCalled();
  expect(f.sessions.clear).not.toHaveBeenCalled();
});

it("renders real tables with headers, current names, grouped counts and estimate wording", async () => {
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({
        projectId: "app",
        usage: {
          tokensIn: 12_345,
          tokensOut: 67_890,
          model: "fixture-model",
          estimatedCost: 1234.5,
        },
      }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  await screen.findByRole("table", { name: S.usage.byAgent });
  expect(screen.getByRole("heading", { name: "Usage", level: 1 })).toBeTruthy();
  expect(screen.getByText(S.usage.hint)).toBeTruthy();
  expect(
    screen.getByText(
      "Estimates use public API prices. Claude and ChatGPT logins run on subscriptions, so you aren't charged these amounts.",
    ),
  ).toBeTruthy();
  expect(screen.getByText(S.usage.periodNote)).toBeTruthy();
  for (const [title, name] of [
    [S.usage.byAgent, "Ada"],
    [S.usage.byProject, "Current project"],
  ]) {
    const heading = screen.getByRole("heading", { name: title, level: 2 });
    const table = screen.getByRole("table", { name: title });
    expect(table.tagName).toBe("TABLE");
    expect(heading.id).not.toBe("");
    expect(table.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(table.hasAttribute("aria-label")).toBe(false);
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent)).toEqual([
      "Name",
      "Sessions",
      "Tokens in",
      "Tokens out",
      "Estimated cost",
    ]);
    expect(
      headers.every((cell) => cell.tagName === "TH" && cell.getAttribute("scope") === "col"),
    ).toBe(true);
    const row = within(table).getByRole("rowheader", { name }).closest("tr")!;
    expect(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["1", "12,345", "67,890", "$1,234.50"]);
  }
  expect([figure("Tokens in"), figure("Tokens out"), figure("Estimated cost")]).toEqual([
    "12,345",
    "67,890",
    "$1,234.50",
  ]);
  expect(screen.queryByText(/session.*(?:no usage data|without a price)/)).toBeNull();
});

it("links saved agents and projects to their pages, but not deleted ones", async () => {
  const usage = { tokensIn: 1, tokensOut: 1, model: "fixture-model" };
  const runs = [{ started: new Date(usageNow).toISOString(), failed: false }];
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({ projectId: "app", usage, runs }),
      usageSession({
        id: "gone",
        agentId: "gone",
        agentName: "Gone",
        projectId: "removed",
        usage,
        runs,
      }),
      usageSession({ id: "none", usage }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  const links = async (name: string) =>
    within(await screen.findByRole("table", { name }))
      .queryAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]);
  expect(await links(S.usage.byAgent)).toEqual([["Ada", "#/agents/ada"]]);
  expect(await links(S.usage.byProject)).toEqual([["Current project", "#/projects/app"]]);
  expect(await links(S.usage.performance)).toEqual([["Ada", "#/agents/ada"]]);
});

it("distinguishes small, zero and missing estimates in rows and totals", async () => {
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({
        usage: { tokensIn: 1, tokensOut: 0, model: "fixture-model", estimatedCost: 0.001 },
      }),
      usageSession({
        id: "zero",
        agentId: "zero",
        agentName: "Zero",
        usage: { tokensIn: 0, tokensOut: 0, model: "fixture-model", estimatedCost: 0 },
      }),
      usageSession({
        id: "unknown",
        agentId: "unknown",
        agentName: "Unknown",
        usage: { tokensIn: 1, tokensOut: 2, model: "unknown" },
      }),
      usageSession({ id: "missing", agentId: "missing", agentName: "Missing" }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  const table = await screen.findByRole("table", { name: S.usage.byAgent });
  expect(figure("Estimated cost")).toBe("< $0.01");
  expect(within(table).getByText("< $0.01")).toBeTruthy();
  expect(within(table).getByText("$0.00")).toBeTruthy();
  expect(within(table).getAllByText("No estimate")).toHaveLength(2);
  expect(screen.getByText(S.usage.missingUsage(1))).toBeTruthy();
  expect(screen.getByText(S.usage.missingPrice(1))).toBeTruthy();
});

it("shows No estimate for an unpriced total and plural notes below the tables", async () => {
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession(),
      usageSession({ id: "missing-two" }),
      usageSession({ id: "unknown-one", usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
      usageSession({ id: "unknown-two", usage: { tokensIn: 3, tokensOut: 4, model: "unknown" } }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  const table = await screen.findByRole("table", { name: S.usage.byProject });
  expect([
    figure("Estimated cost"),
    figure("Sessions"),
    figure("Tokens in"),
    figure("Tokens out"),
  ]).toEqual(["No estimate", "4", "4", "6"]);
  const usageNote = screen.getByText(S.usage.missingUsage(2));
  expect(table.compareDocumentPosition(usageNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(S.usage.missingPrice(2))).toBeTruthy();
});

it.each([
  [0, "$0.00"],
  [0.000001, "< $0.01"],
  [0.009999, "< $0.01"],
  [0.01, "$0.01"],
  [0.015, "$0.02"],
])("formats a stored estimate of %s as %s", async (estimatedCost, formatted) => {
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({ usage: { tokensIn: 1, tokensOut: 0, model: "fixture-model", estimatedCost } }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  await screen.findByRole("table", { name: S.usage.byAgent });
  expect(figure("Estimated cost")).toBe(formatted);
});

it("shows an empty period with zero counts and no exclusion notes", async () => {
  const user = userEvent.setup();
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [usageSession({ updatedAt: new Date(usageNow - 31 * usageDay).toISOString() })],
  });
  render(createElement(UsageScreen, usageProps()));
  expect(await screen.findByText("No sessions in this period.")).toBeTruthy();
  expect([
    figure("Estimated cost"),
    figure("Sessions"),
    figure("Tokens in"),
    figure("Tokens out"),
  ]).toEqual(["No estimate", "0", "0", "0"]);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText(/session.*(?:no usage data|without a price)/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "All time" }));
  expect(screen.queryByText(S.usage.empty)).toBeNull();
  expect(screen.getAllByRole("table")).toHaveLength(2);
});

it("shows loading until sessions and current resource names finish loading", async () => {
  const pending = deferred<Awaited<ReturnType<typeof f.list>>>();
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession()] });
  f.list.mockReturnValueOnce(pending.promise);
  history.replaceState(null, "", "#/usage");
  render(createElement(App));
  expect(screen.getByRole("status", { name: "" }).textContent).toBe(S.usage.loading);
  expect(screen.queryByText(S.usage.empty)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  await act(async () => {
    pending.resolve({ ok: true, value: [savedAgent()] });
  });
  expect(await screen.findByRole("rowheader", { name: "Ada" })).toBeTruthy();
  expect(screen.queryByRole("status", { name: "" })).toBeNull();
});

it.each(["sessions", "agents", "projects"] as const)(
  "recovers from a %s load error with Retry without showing initial loading again",
  async (resource) => {
    const user = userEvent.setup();
    const list =
      resource === "sessions" ? f.sessions.list : resource === "agents" ? f.list : f.projects.list;
    list.mockResolvedValueOnce({ ok: false, code: "storage" });
    history.replaceState(null, "", "#/usage");
    render(createElement(App));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", S.usage.loadError);
    expect(screen.queryByText(S.usage.empty)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    const pending = deferred<Awaited<ReturnType<typeof f.sessions.list>>>();
    f.sessions.list.mockReturnValueOnce(pending.promise);
    const retry = screen.getByRole("button", { name: S.common.retry });
    await user.click(retry);
    if (resource === "sessions") expect((retry as HTMLButtonElement).disabled).toBe(true);
    else expect(screen.queryByRole("button", { name: S.common.retry })).toBeNull();
    expect(screen.queryByRole("status", { name: "" })).toBeNull();
    await act(async () => {
      pending.resolve({ ok: true, value: [] });
    });
    expect(await screen.findByText(S.usage.empty)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(f.sessions.list).toHaveBeenCalledTimes(2);
    expect(f.list).toHaveBeenCalledTimes(resource === "agents" ? 2 : 1);
    expect(f.projects.list).toHaveBeenCalledTimes(resource === "projects" ? 2 : 1);
  },
);

it("opens Usage from the sidebar and reloads sessions on reentry while reusing App resource names", async () => {
  const user = userEvent.setup();
  render(createElement(App));
  const link = screen.getByRole("link", { name: S.nav.usage });
  await user.click(link);
  expect(location.hash).toBe("#/usage");
  expect(await screen.findByText(S.usage.empty)).toBeTruthy();
  expect(link.getAttribute("aria-current")).toBe("page");
  await user.click(screen.getByRole("button", { name: "All time" }));
  await user.click(screen.getByRole("link", { name: S.nav.files }));
  await screen.findByRole("heading", { name: S.templates.title });
  expect(link.getAttribute("aria-current")).toBeNull();
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({
        projectId: "app",
        usage: { tokensIn: 12, tokensOut: 3, model: "fixture-model", estimatedCost: 0.25 },
      }),
    ],
  });
  f.list.mockResolvedValue({ ok: true, value: [] });
  f.projects.list.mockResolvedValue({ ok: true, value: [] });
  await user.click(link);
  expect(await screen.findByRole("rowheader", { name: "Ada" })).toBeTruthy();
  expect(screen.getByRole("rowheader", { name: "Current project" })).toBeTruthy();
  expect(f.list).toHaveBeenCalledOnce();
  expect(f.projects.list).toHaveBeenCalledOnce();
  expect(figure("Estimated cost")).toBe("$0.25");
  expect(screen.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(f.sessions.list).toHaveBeenCalledTimes(3);
});

it("ignores the stale result of overlapping loads while the screen stays mounted", async () => {
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.list>>>();
  f.sessions.list.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    ok: true,
    value: [usageSession({ agentId: "fresh", agentName: "Fresh" })],
  });
  render(createElement(StrictMode, null, createElement(UsageScreen, usageProps())));
  expect(await screen.findByRole("rowheader", { name: "Fresh (deleted)" })).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
  await act(async () => {
    pending.resolve({
      ok: true,
      value: [
        usageSession({ agentId: "stale", agentName: "Stale" }),
        usageSession({ id: "stale-two" }),
      ],
    });
  });
  expect(screen.queryByRole("rowheader", { name: "Stale (deleted)" })).toBeNull();
  expect(screen.getByRole("rowheader", { name: "Fresh (deleted)" })).toBeTruthy();
  expect(figure("Sessions")).toBe("1");
});

it("refreshes the Today boundary when switching periods after local midnight", async () => {
  const user = userEvent.setup();
  const beforeMidnight = new Date(2026, 2, 10, 23, 59).getTime();
  vi.setSystemTime(beforeMidnight);
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [usageSession({ updatedAt: new Date(beforeMidnight).toISOString() })],
  });
  render(createElement(UsageScreen, usageProps()));
  await screen.findByRole("table", { name: S.usage.byAgent });
  expect(figure("Sessions")).toBe("1");
  vi.setSystemTime(new Date(2026, 2, 11, 0, 1));
  await user.click(screen.getByRole("button", { name: S.usage.periods.today }));
  expect(screen.getByText(S.usage.empty)).toBeTruthy();
  expect(figure("Sessions")).toBe("0");
  expect(f.sessions.list).toHaveBeenCalledOnce();
});

it("updates resource names from props without loading resources or sessions again", async () => {
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession({ projectId: "app" })] });
  const props = usageProps();
  const view = render(createElement(UsageScreen, props));
  await screen.findByRole("rowheader", { name: "Ada" });
  view.rerender(createElement(UsageScreen, { ...props, agents: [], projects: [] }));
  expect(screen.getByRole("rowheader", { name: "Saved Ada (deleted)" })).toBeTruthy();
  expect(screen.getByRole("rowheader", { name: "Deleted project" })).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledOnce();
  expect(f.list).not.toHaveBeenCalled();
  expect(f.projects.list).not.toHaveBeenCalled();
});

it("renders forecast and performance below the current tables and keeps forecast independent of the period", async () => {
  const user = userEvent.setup();
  const started = new Date(usageNow - 2 * usageDay).toISOString();
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({
        id: "history",
        createdAt: new Date(usageNow - 14 * usageDay).toISOString(),
        updatedAt: started,
        usage: { tokensIn: 1000, tokensOut: 200, model: "fixture", estimatedCost: 14 },
        runs: [
          { started, durationMs: 42_000, failed: false },
          { started, failed: true },
        ],
      }),
      usageSession({
        id: "deleted",
        agentId: "gone",
        agentName: "Gone",
        updatedAt: started,
        usage: { tokensIn: 2, tokensOut: 3, model: "fixture", estimatedCost: 7 },
        runs: [{ started, failed: true }],
      }),
      usageSession({
        id: "unpriced",
        updatedAt: started,
        usage: { tokensIn: 1, tokensOut: 1, model: "unknown" },
      }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  const forecast = await screen.findByRole("table", { name: S.usage.forecast });
  const performance = screen.getByRole("table", { name: S.usage.performance });
  expect(
    screen.getAllByRole("table").map((table) => table.getAttribute("aria-labelledby")),
  ).toEqual(
    [S.usage.byAgent, S.usage.byProject, S.usage.forecast, S.usage.performance].map(
      (name) => screen.getByRole("heading", { name }).id,
    ),
  );
  expect(screen.getByText("Based on the last 14 days")).toBeTruthy();
  expect(screen.getByText(S.usage.forecastNote)).toBeTruthy();
  expect(
    within(forecast).getByRole("columnheader", { name: S.usage.forecastEstimate }),
  ).toBeTruthy();
  expect(
    within(forecast)
      .getAllByRole("rowheader")
      .map((cell) => cell.textContent),
  ).toEqual(["Ada", "Gone (deleted)", "Total"]);
  expect(
    within(forecast)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["$30.00", "$15.00", "$45.00"]);
  const ada = within(performance).getByRole("rowheader", { name: "Ada" }).closest("tr")!;
  expect(
    within(ada)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["2", "42s", "50%", "1,202"]);
  expect(within(forecast.closest("section")!).getByText(S.usage.missingPrice(1))).toBeTruthy();
  const forecastBefore = forecast.textContent;
  await user.click(screen.getByRole("button", { name: S.usage.periods.today }));
  expect(screen.getByText(S.usage.performanceEmpty)).toBeTruthy();
  expect(screen.getByRole("table", { name: S.usage.forecast }).textContent).toBe(forecastBefore);
  await user.click(screen.getByRole("button", { name: S.usage.periods.all }));
  expect(screen.getByRole("table", { name: S.usage.performance })).toBeTruthy();
});

it("shows both new empty states when there are no sessions", async () => {
  render(createElement(UsageScreen, usageProps()));
  expect(await screen.findByText("Forecasts appear after 7 days of usage.")).toBeTruthy();
  expect(screen.getByText("No finished runs in this period.")).toBeTruthy();
  expect(screen.getByRole("heading", { name: S.usage.forecast })).toBeTruthy();
  expect(screen.getByRole("heading", { name: S.usage.performance })).toBeTruthy();
});

it("shows an empty forecast with its missing-price count when enough history has no priced usage", async () => {
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [
      usageSession({
        createdAt: new Date(usageNow - 7 * usageDay).toISOString(),
        usage: { tokensIn: 1, tokensOut: 2, model: "unknown" },
      }),
    ],
  });
  render(createElement(UsageScreen, usageProps()));
  const empty = await screen.findByText(S.usage.forecastNoCost);
  const section = within(empty.closest("section")!);
  expect(section.getByText(S.usage.missingPrice(1))).toBeTruthy();
  expect(section.getByText("Based on the last 7 days")).toBeTruthy();
});
