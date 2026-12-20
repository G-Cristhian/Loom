// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { S } from "../src/strings.js";
import type { SessionSearchResponse } from "../src/sessions/session-search.js";
import { sessionPath } from "../ui/src/lib/hash-router";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";

afterEach(() => {
  cleanup(); localStorage.clear(); history.replaceState(null, "", "#/");
  vi.useRealTimers(); vi.restoreAllMocks();
});
async function fixture() {
  const f = await installFakeBridge([savedAgent()]);
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({ installed: true, signedIn: true, tokenSaved: false });
  const saved = await f.sessionStore.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", title: "Research notes", text: "Initial prompt" });
  const open = async (path = "#/sessions") => {
    history.replaceState(null, "", path); render(createElement(App));
    await screen.findByRole("link", { name: "Ada Initial prompt" });
  };
  return { ...f, saved, open };
}
const input = () => screen.getByRole("searchbox", { name: S.sessions.search.label }) as HTMLInputElement;
const sidebar = () => within(screen.getByRole("complementary", { name: S.sessions.list }));
const announcement = () => sidebar().getByRole("status");
const change = (value: string) => fireEvent.change(input(), { target: { value } });
const tick = (milliseconds = 150) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
function found(title: string): SessionSearchResponse {
  return { more: false, results: [{ id: "found", title, agentName: "Ada", updatedAt: "2026-01-01T00:00:00.000Z",
    snippet: { before: "Before ", match: title, after: " after", cutBefore: false, cutAfter: false } }] };
}

it("waits for 150 ms of quiet input, ignores short trimmed queries, and announces only finished searches", async () => {
  const f = await fixture(); await f.open();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  f.sessions.search.mockReturnValueOnce(pending.promise);
  vi.useFakeTimers();
  change(" a "); await tick(200);
  expect(f.sessions.search).not.toHaveBeenCalled();
  expect(sidebar().getByRole("link", { name: "Ada Initial prompt" })).toBeTruthy();
  change("in"); await tick(100); change(" initial "); await tick(149);
  expect(f.sessions.search).not.toHaveBeenCalled();
  expect(announcement().textContent).toBe("");
  expect(sidebar().queryByRole("link", { name: "Ada Initial prompt" })).toBeNull();
  await tick(1);
  expect(f.sessions.search).toHaveBeenCalledExactlyOnceWith("initial");
  expect(announcement().textContent).toBe("");
  await act(async () => pending.resolve({ ok: true, value: found("Initial") }));
  expect(sidebar().getByText("Initial", { selector: "mark" })).toBeTruthy();
  expect(announcement().textContent).toBe(S.sessions.search.count(1));
  expect(announcement().getAttribute("aria-live")).toBe("polite");
  change("initial next");
  expect(announcement().textContent).toBe(S.sessions.search.count(1));
});
it.each(["success", "error"])("drops an older slower %s response after a newer result", async (outcome) => {
  const f = await fixture(); await f.open();
  const old = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  const latest = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  f.sessions.search.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  vi.useFakeTimers();
  change("old"); await tick(); change("latest"); await tick();
  await act(async () => latest.resolve({ ok: true, value: found("Latest result") }));
  await act(async () => old.resolve(outcome === "success" ? { ok: true, value: found("Old result") } : { ok: false, code: "storage" }));
  expect(sidebar().getByText("Latest result", { selector: "strong" })).toBeTruthy();
  expect(sidebar().queryByText("Old result", { selector: "strong" })).toBeNull();
  expect(sidebar().queryByText(S.sessions.search.error)).toBeNull();
  expect(announcement().textContent).toBe(S.sessions.search.count(1));
});
it("drops a stale response during the next query's debounce and after clearing", async () => {
  const f = await fixture(); await f.open();
  const old = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  const latest = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  f.sessions.search.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
  vi.useFakeTimers();
  change("old"); await tick(); change("latest");
  await act(async () => old.resolve({ ok: true, value: found("Old result") }));
  expect(sidebar().queryByText("Old result", { selector: "strong" })).toBeNull();
  expect(announcement().textContent).toBe("");
  await tick(); change("");
  await act(async () => latest.resolve({ ok: true, value: found("Latest result") }));
  expect(sidebar().getByRole("link", { name: "Ada Initial prompt" })).toBeTruthy();
  expect(sidebar().queryByText("Latest result", { selector: "strong" })).toBeNull();
  expect(announcement().textContent).toBe("");
});
it.each(["button", "escape", "input"])("clears with %s and restores the normal list", async (method) => {
  const f = await fixture(); await f.open();
  change("initial"); await sidebar().findByText("Research notes", { selector: "strong" });
  if (method === "button") await userEvent.setup().click(sidebar().getByRole("button", { name: S.sessions.search.clear }));
  else if (method === "escape") fireEvent.keyDown(input(), { key: "Escape" });
  else change("");
  expect(input().value).toBe("");
  expect(sidebar().getByRole("link", { name: "Ada Initial prompt" })).toBeTruthy();
  expect(announcement().textContent).toBe("");
  expect(f.sessions.search).toHaveBeenCalledOnce();
});
it("renders title, agent, medium date and safe highlighted snippets, then navigates while retaining the query", async () => {
  const f = await fixture();
  const saved = await f.sessionStore.appendMessage(f.saved.id, { id: "reply", role: "agent", text: "Before <img src=x> NEEDLE after", createdAt: f.saved.updatedAt });
  await f.open();
  const pane = document.querySelector(".sessions-pane")!;
  const beforeSearch = pane.textContent;
  change("needle");
  const row = await sidebar().findByRole("link", { name: /Research notes Ada/ });
  expect(row.getAttribute("href")).toBe(sessionPath(saved.id));
  expect(row.querySelector("mark")?.textContent).toBe("NEEDLE");
  expect(row.querySelector("img")).toBeNull();
  expect(row.querySelector(".session-search-snippet")?.textContent).toBe("Before <img src=x> NEEDLE after");
  const date = row.querySelector("time")!;
  expect(date.getAttribute("datetime")).toBe(saved.updatedAt);
  expect(date.textContent).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(saved.updatedAt)));
  expect(pane.textContent).toBe(beforeSearch);
  await userEvent.setup().click(row);
  await screen.findByRole("heading", { name: saved.title });
  expect(location.hash).toBe(sessionPath(saved.id));
  expect(row.getAttribute("aria-current")).toBe("page");
  expect(input().value).toBe("needle");
  expect(f.sessions.search).toHaveBeenCalledOnce();
});
it("shows the trimmed query in the no-results state and announces zero", async () => {
  const f = await fixture(); await f.open();
  change('  <missing> "phrase"  ');
  const hint = await sidebar().findByText(S.sessions.search.noResults('<missing> "phrase"'));
  expect(hint.closest(".empty-state")).toBeTruthy();
  expect(announcement().textContent).toBe(S.sessions.search.count(0));
});
it("shows a safe error with a working Retry for the same query", async () => {
  const f = await fixture(); await f.open();
  f.sessions.search.mockResolvedValueOnce({ ok: false, code: "storage" });
  change("initial");
  expect((await sidebar().findByRole("alert")).textContent).toBe(S.sessions.search.error);
  expect(announcement().textContent).toBe("");
  await userEvent.setup().click(sidebar().getByRole("button", { name: S.common.retry }));
  await sidebar().findByText("Research notes", { selector: "strong" });
  expect(sidebar().queryByRole("alert")).toBeNull();
  expect(f.sessions.search).toHaveBeenNthCalledWith(2, "initial");
  expect(input().value).toBe("initial");
});
it("announces plural counts and displays the first-50 note only when more matches exist", async () => {
  const f = await fixture(); await f.open();
  const results = Array.from({ length: 3 }, (_, index) => ({ ...found("Found").results[0], id: `found-${index}` }));
  f.sessions.search.mockResolvedValueOnce({ ok: true, value: { results, more: false } });
  change("found");
  await waitFor(() => expect(announcement().textContent).toBe(S.sessions.search.count(3)));
  expect(sidebar().queryByText(S.sessions.search.more)).toBeNull();
  f.sessions.search.mockResolvedValueOnce({ ok: true, value: { results: Array.from({ length: 50 }, (_, index) => ({ ...results[0], id: `found-${index}` })), more: true } });
  change("found many");
  expect(await sidebar().findByText(S.sessions.search.more)).toBeTruthy();
  expect(sidebar().getAllByRole("listitem")).toHaveLength(50);
  expect(announcement().textContent).toBe(S.sessions.search.count(50, true));
});
it("refreshes after done and started events while a query is active, including newly saved replies", async () => {
  const f = await fixture(); await f.open();
  change("needle"); await sidebar().findByText(S.sessions.search.noResults("needle"));
  const message = { id: "reply", role: "agent" as const, text: "New needle reply", createdAt: new Date().toISOString() };
  await f.sessionStore.appendMessage(f.saved.id, message);
  act(() => f.emitSession({ type: "done", sessionId: f.saved.id, message }));
  await sidebar().findByText("Research notes", { selector: "strong" });
  expect(announcement().textContent).toBe(S.sessions.search.count(1));
  const next = await f.sessionStore.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", title: "New conversation", text: "Another needle" });
  act(() => f.emitSession({ type: "started", sessionId: next.id }));
  await sidebar().findByText("New conversation", { selector: "strong" });
  expect(announcement().textContent).toBe(S.sessions.search.count(2));
  expect(f.sessions.search).toHaveBeenCalledTimes(3);
  change("");
  act(() => f.emitSession({ type: "done", sessionId: next.id, message }));
  expect(f.sessions.search).toHaveBeenCalledTimes(3);
});
it("limits typed input to 200 characters", async () => {
  const f = await fixture(); await f.open();
  expect(input().maxLength).toBe(200);
  await userEvent.setup({ delay: null }).type(input(), "x".repeat(201));
  expect(input().value).toHaveLength(200);
});
