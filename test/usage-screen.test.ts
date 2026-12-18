// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
  f.projects.list.mockResolvedValue({ ok: true, value: [{ id: "app", name: "Current project", type: "code",
    additionalContext: "", agents: [], contextFiles: [], createdAt: new Date(usageNow).toISOString() }] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); localStorage.clear(); history.replaceState(null, "", "#/"); });

function figure(label: string) {
  return screen.getAllByText(label).find((element) => element.tagName === "DT")?.nextElementSibling?.textContent;
}

it("defaults to 30 days and changes figures through all periods with keyboard accessible buttons", async () => {
  const user = userEvent.setup();
  f.sessions.list.mockResolvedValue({ ok: true, value: [0, 2, 10, 40].map((days, index) => usageSession({
    id: `session-${index}`, updatedAt: new Date(usageNow - days * usageDay).toISOString(),
    usage: { tokensIn: 100, tokensOut: 20, model: "fixture-model", estimatedCost: 0.1 },
  })) });
  render(createElement(UsageScreen));
  await screen.findByRole("table", { name: S.usage.byAgent });
  const selector = within(screen.getByRole("group", { name: S.usage.period }));
  expect(selector.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe("true");
  expect([figure("Estimated cost"), figure("Tokens in"), figure("Tokens out"), figure("Sessions")]).toEqual(["$0.30", "300", "60", "3"]);
  const today = selector.getByRole("button", { name: "Today" });
  today.focus(); await user.keyboard("{Enter}");
  expect(today.getAttribute("aria-pressed")).toBe("true");
  expect(selector.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe("false");
  expect([figure("Estimated cost"), figure("Tokens in"), figure("Tokens out"), figure("Sessions")]).toEqual(["$0.10", "100", "20", "1"]);
  await user.click(selector.getByRole("button", { name: "Last 7 days" }));
  expect(figure("Sessions")).toBe("2");
  await user.click(selector.getByRole("button", { name: "All time" }));
  expect([figure("Estimated cost"), figure("Tokens in"), figure("Tokens out"), figure("Sessions")]).toEqual(["$0.40", "400", "80", "4"]);
  expect(f.sessions.list).toHaveBeenCalledOnce();
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.sessions.send).not.toHaveBeenCalled();
  expect(f.sessions.clear).not.toHaveBeenCalled();
});

it("renders real tables with headers, current names, grouped counts and estimate wording", async () => {
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession({ projectId: "app",
    usage: { tokensIn: 12_345, tokensOut: 67_890, model: "fixture-model", estimatedCost: 1234.5 } })] });
  render(createElement(UsageScreen));
  await screen.findByRole("table", { name: S.usage.byAgent });
  expect(screen.getByRole("heading", { name: "Usage", level: 1 })).toBeTruthy();
  expect(screen.getByText(S.usage.hint)).toBeTruthy();
  expect(screen.getByText("Estimates use public API prices. Claude and ChatGPT logins run on subscriptions, so you aren't charged these amounts.")).toBeTruthy();
  expect(screen.getByText(S.usage.periodNote)).toBeTruthy();
  for (const [title, name] of [[S.usage.byAgent, "Ada"], [S.usage.byProject, "Current project"]]) {
    expect(screen.getByRole("heading", { name: title, level: 2 })).toBeTruthy();
    const table = screen.getByRole("table", { name: title });
    expect(table.tagName).toBe("TABLE");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent)).toEqual(["Name", "Sessions", "Tokens in", "Tokens out", "Estimated cost"]);
    expect(headers.every((cell) => cell.tagName === "TH" && cell.getAttribute("scope") === "col")).toBe(true);
    const row = within(table).getByRole("rowheader", { name }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["1", "12,345", "67,890", "$1,234.50"]);
  }
  expect([figure("Tokens in"), figure("Tokens out"), figure("Estimated cost")]).toEqual(["12,345", "67,890", "$1,234.50"]);
  expect(screen.queryByText(/session.*(?:no usage data|without a price)/)).toBeNull();
});

it("distinguishes small, zero and missing estimates in rows and totals", async () => {
  f.sessions.list.mockResolvedValue({ ok: true, value: [
    usageSession({ usage: { tokensIn: 1, tokensOut: 0, model: "fixture-model", estimatedCost: 0.001 } }),
    usageSession({ id: "zero", agentId: "zero", agentName: "Zero", usage: { tokensIn: 0, tokensOut: 0, model: "fixture-model", estimatedCost: 0 } }),
    usageSession({ id: "unknown", agentId: "unknown", agentName: "Unknown", usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
    usageSession({ id: "missing", agentId: "missing", agentName: "Missing" }),
  ] });
  render(createElement(UsageScreen));
  const table = await screen.findByRole("table", { name: S.usage.byAgent });
  expect(figure("Estimated cost")).toBe("< $0.01");
  expect(within(table).getByText("< $0.01")).toBeTruthy();
  expect(within(table).getByText("$0.00")).toBeTruthy();
  expect(within(table).getAllByText("No estimate")).toHaveLength(2);
  expect(screen.getByText(S.usage.missingUsage(1))).toBeTruthy();
  expect(screen.getByText(S.usage.missingPrice(1))).toBeTruthy();
});

it("shows No estimate for an unpriced total and plural notes below the tables", async () => {
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession(), usageSession({ id: "missing-two" }),
    usageSession({ id: "unknown-one", usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
    usageSession({ id: "unknown-two", usage: { tokensIn: 3, tokensOut: 4, model: "unknown" } })] });
  render(createElement(UsageScreen));
  const table = await screen.findByRole("table", { name: S.usage.byProject });
  expect([figure("Estimated cost"), figure("Sessions"), figure("Tokens in"), figure("Tokens out")]).toEqual(["No estimate", "4", "4", "6"]);
  const usageNote = screen.getByText(S.usage.missingUsage(2));
  expect(table.compareDocumentPosition(usageNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText(S.usage.missingPrice(2))).toBeTruthy();
});

it.each([[0, "$0.00"], [0.000001, "< $0.01"], [0.009999, "< $0.01"], [0.01, "$0.01"], [0.015, "$0.02"]])(
  "formats a stored estimate of %s as %s", async (estimatedCost, formatted) => {
    f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession({ usage: { tokensIn: 1, tokensOut: 0, model: "fixture-model", estimatedCost } })] });
    render(createElement(UsageScreen));
    await screen.findByRole("table", { name: S.usage.byAgent });
    expect(figure("Estimated cost")).toBe(formatted);
  },
);

it("shows an empty period with zero counts and no exclusion notes", async () => {
  const user = userEvent.setup();
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession({ updatedAt: new Date(usageNow - 31 * usageDay).toISOString() })] });
  render(createElement(UsageScreen));
  expect(await screen.findByText("No sessions in this period.")).toBeTruthy();
  expect([figure("Estimated cost"), figure("Sessions"), figure("Tokens in"), figure("Tokens out")]).toEqual(["No estimate", "0", "0", "0"]);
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
  render(createElement(UsageScreen));
  expect(screen.getByRole("status").textContent).toBe(S.usage.loading);
  expect(screen.queryByText(S.usage.empty)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  await act(async () => { pending.resolve({ ok: true, value: [savedAgent()] }); });
  expect(await screen.findByRole("rowheader", { name: "Ada" })).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
});

it.each(["sessions", "agents", "projects"] as const)("recovers from a %s load error with Retry without showing initial loading again", async (resource) => {
  const user = userEvent.setup();
  const list = resource === "sessions" ? f.sessions.list : resource === "agents" ? f.list : f.projects.list;
  list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(UsageScreen));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", S.usage.loadError);
  expect(screen.queryByText(S.usage.empty)).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.list>>>();
  f.sessions.list.mockReturnValueOnce(pending.promise);
  const retry = screen.getByRole("button", { name: S.common.retry });
  await user.click(retry);
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("status")).toBeNull();
  await act(async () => { pending.resolve({ ok: true, value: [] }); });
  expect(await screen.findByText(S.usage.empty)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
  expect(f.list).toHaveBeenCalledTimes(2);
  expect(f.projects.list).toHaveBeenCalledTimes(2);
});

it("opens Usage from the sidebar and reloads fresh summaries and names on reentry", async () => {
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
  f.sessions.list.mockResolvedValue({ ok: true, value: [usageSession({ projectId: "app", usage: { tokensIn: 12, tokensOut: 3, model: "fixture-model", estimatedCost: 0.25 } })] });
  f.list.mockResolvedValue({ ok: true, value: [] });
  f.projects.list.mockResolvedValue({ ok: true, value: [] });
  await user.click(link);
  expect(await screen.findByRole("rowheader", { name: "Saved Ada (deleted)" })).toBeTruthy();
  expect(screen.getByRole("rowheader", { name: "Deleted project" })).toBeTruthy();
  expect(figure("Estimated cost")).toBe("$0.25");
  expect(screen.getByRole("button", { name: "Last 30 days" }).getAttribute("aria-pressed")).toBe("true");
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
});

it("ignores a pending load after navigating away", async () => {
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.list>>>();
  f.sessions.list.mockReturnValueOnce(pending.promise);
  history.replaceState(null, "", "#/usage");
  const user = userEvent.setup(); render(createElement(App));
  expect(screen.getByRole("status").textContent).toBe(S.usage.loading);
  await user.click(screen.getByRole("link", { name: S.nav.files }));
  await screen.findByRole("heading", { name: S.templates.title });
  await act(async () => { pending.resolve({ ok: false, code: "storage" }); });
  await waitFor(() => expect(screen.queryByText(S.usage.loadError)).toBeNull());
});
