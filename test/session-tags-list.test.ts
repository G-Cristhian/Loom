// @vitest-environment jsdom
import { createElement, useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useSessionTagFilter } from "../ui/src/sessions/session-tag-filter";
import { sessionSummary, type SessionSummary } from "../src/sessions/session.js";
import { App } from "../ui/src/App";
import { VISIT_KEY } from "../ui/src/lib/storage-keys";
import { S } from "../src/strings.js";
import { sessionPath } from "../ui/src/lib/hash-router";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const sidebar = () => within(screen.getByRole("complementary", { name: S.sessions.list }));
const filter = () => within(sidebar().getByRole("group", { name: S.sessions.tags.filter }));
const input = () => screen.getByRole("combobox", { name: S.sessions.tags.add }) as HTMLInputElement;
const rowIds = () =>
  sidebar()
    .getAllByRole("listitem")
    .map((row) => row.querySelector("a")!.getAttribute("href"));

async function fixture() {
  const f = await installFakeBridge([savedAgent()]);
  const create = async (title: string, tags: string[]) => {
    const saved = await f.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      title,
      text: "Shared prompt",
    });
    return f.sessionStore.setTags(saved.id, tags);
  };
  const open = async (id = "") => {
    history.replaceState(null, "", id ? sessionPath(id) : "#/sessions");
    render(createElement(App));
    await waitFor(() => expect(sidebar().queryByText(S.sessions.loading)).toBeNull());
    if (id) await screen.findByRole("combobox", { name: S.sessions.tags.add });
  };
  return { ...f, create, open };
}

it("shows three badges after the preview with +N, and alphabetic case-insensitive toggle buttons", async () => {
  const f = await fixture();
  const saved = await f.create("Tagged title", ["zebra", "Alpha", "draft", "bug", "client-x"]);
  await f.create("Second title", ["alpha"]);
  await f.open();
  const row = sidebar()
    .getAllByRole("link")
    .find((link) => link.getAttribute("href") === sessionPath(saved.id))!;
  expect(row.querySelector("strong")?.textContent).toBe("Tagged title");
  expect(row.querySelector(".session-list-agent")?.textContent).toBe("Ada");
  expect(row.querySelector(".session-list-agent + span")?.textContent).toBe("Shared prompt");
  expect(
    [...row.querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent),
  ).toEqual(["zebra", "Alpha", "draft", "+2"]);
  expect(row.textContent!.indexOf("Shared prompt")).toBeLessThan(row.textContent!.indexOf("zebra"));
  const buttons = filter().getAllByRole("button");
  expect(buttons.map((button) => button.textContent!.toLowerCase())).toEqual([
    "alpha",
    "bug",
    "client-x",
    "draft",
    "zebra",
  ]);
  expect(buttons.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
  expect(row.getAttribute("href")).toBe(sessionPath(saved.id));
});
it("filters by ALL selected tags, toggles them off, clears, and announces counts", async () => {
  const f = await fixture();
  const both = await f.create("Both", ["Draft", "bug"]);
  const draft = await f.create("Draft only", ["draft"]);
  const bug = await f.create("Bug only", ["bug"]);
  await f.create("Untagged", []);
  await f.open();
  const user = userEvent.setup();
  await user.click(filter().getByRole("button", { name: /^draft$/i }));
  expect(rowIds().sort()).toEqual([both, draft].map((saved) => sessionPath(saved.id)).sort());
  expect(
    filter()
      .getByRole("button", { name: /^draft$/i })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    sidebar()
      .getByText(S.sessions.tags.matches(2))
      .closest('[role="status"]')
      ?.getAttribute("aria-live"),
  ).toBe("polite");
  await user.click(filter().getByRole("button", { name: "bug" }));
  expect(rowIds()).toEqual([sessionPath(both.id)]);
  expect(sidebar().getByText("1 session matches")).toBeTruthy();
  await user.click(filter().getByRole("button", { name: /^draft$/i }));
  expect(rowIds().sort()).toEqual([both, bug].map((saved) => sessionPath(saved.id)).sort());
  await user.click(filter().getByRole("button", { name: S.sessions.tags.clear }));
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(filter().getAllByRole("button", { pressed: false })[0]);
  expect(rowIds()).toHaveLength(4);
  expect(sidebar().getByText(S.sessions.tags.matches(4))).toBeTruthy();
  expect(location.hash).toBe("#/sessions");
  expect(Object.keys(localStorage)).toEqual([VISIT_KEY]);
});
it("shows the empty-match message and Clear tags for disjoint selected tags", async () => {
  const f = await fixture();
  await f.create("Draft", ["draft"]);
  await f.create("Bug", ["bug"]);
  await f.open();
  fireEvent.click(filter().getByRole("button", { name: "draft" }));
  fireEvent.click(filter().getByRole("button", { name: "bug" }));
  expect(sidebar().queryAllByRole("listitem")).toHaveLength(0);
  expect(sidebar().getByText(S.sessions.tags.noMatches)).toBeTruthy();
  expect(sidebar().getByText(S.sessions.tags.matches(0))).toBeTruthy();
  await userEvent
    .setup()
    .click(
      within(
        sidebar().getByText(S.sessions.tags.noMatches).closest(".empty-state") as HTMLElement,
      ).getByRole("button", { name: S.sessions.tags.clear }),
    );
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(filter().getAllByRole("button", { pressed: false })[0]);
  expect(rowIds()).toHaveLength(2);
  expect(sidebar().queryByText(S.sessions.tags.noMatches)).toBeNull();
});
it("filters search results by summary id, shows badges there, and updates without another search", async () => {
  const f = await fixture();
  const both = await f.create("Both", ["draft", "bug"]);
  await f.create("Draft", ["draft"]);
  await f.create("Bug", ["bug"]);
  await f.open();
  fireEvent.change(sidebar().getByRole("searchbox"), { target: { value: "Shared" } });
  await waitFor(() =>
    expect(sidebar().getAllByText("Shared", { selector: "mark" })).toHaveLength(3),
  );
  fireEvent.click(filter().getByRole("button", { name: "draft" }));
  fireEvent.click(filter().getByRole("button", { name: "bug" }));
  expect(rowIds()).toEqual([sessionPath(both.id)]);
  expect(
    sidebar().getByRole("link", { name: /Both/ }).querySelectorAll('[data-slot="badge"]'),
  ).toHaveLength(2);
  expect(sidebar().getByText(S.sessions.tags.matches(1))).toBeTruthy();
  expect(f.sessions.search).toHaveBeenCalledOnce();
  fireEvent.click(filter().getByRole("button", { name: S.sessions.tags.clear }));
  expect(rowIds()).toHaveLength(3);
  fireEvent.change(sidebar().getByRole("searchbox"), { target: { value: "Missing" } });
  await sidebar().findByText(S.sessions.search.noResults("Missing"));
  fireEvent.click(filter().getByRole("button", { name: "bug" }));
  expect(sidebar().getByText(S.sessions.tags.noMatches)).toBeTruthy();
});
it("drops a stale selection after removing its last tag, refreshes rows and suggestions, and restores cleared filters on remount", async () => {
  const f = await fixture();
  const first = await f.create("First", ["draft"]);
  const second = await f.create("Second", []);
  await f.open(first.id);
  fireEvent.click(filter().getByRole("button", { name: "draft" }));
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.setTags>>>();
  f.sessions.setTags.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: S.sessions.tags.remove("draft") }));
  const saved = await f.sessionStore.setTags(first.id, []);
  await act(async () => pending.resolve({ ok: true, value: saved }));
  expect(sidebar().queryByRole("group", { name: S.sessions.tags.filter })).toBeNull();
  expect(rowIds()).toHaveLength(2);
  expect(sidebar().getByText(S.sessions.tags.matches(2))).toBeTruthy();
  fireEvent.change(input(), { target: { value: "new-tag" } });
  fireEvent.keyDown(input(), { key: "Enter" });
  await filterAfterSave("new-tag");
  await userEvent.setup().click(
    sidebar()
      .getAllByRole("link")
      .find((link) => link.getAttribute("href") === sessionPath(second.id))!,
  );
  await screen.findByRole("heading", { name: "Second" });
  await waitFor(() =>
    expect(document.querySelector('datalist option[value="new-tag"]')).toBeTruthy(),
  );
  expect(f.sessions.list).toHaveBeenCalledOnce();
  fireEvent.click(filter().getByRole("button", { name: "new-tag" }));
  expect(rowIds()).toEqual([sessionPath(first.id)]);
  cleanup();
  await f.open(second.id);
  expect(filter().getByRole("button", { name: "new-tag" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
  expect(rowIds()).toHaveLength(2);
});
async function filterAfterSave(tag: string) {
  await waitFor(() => expect(filter().getByRole("button", { name: tag })).toBeTruthy());
}
it("shows the first 15 tags and expands or collapses all tags", async () => {
  const f = await fixture();
  await f.create(
    "Many tags",
    Array.from({ length: 20 }, (_, i) => `tag-${String(i).padStart(2, "0")}`),
  );
  await f.open();
  expect(filter().getAllByRole("button", { pressed: false })).toHaveLength(15);
  fireEvent.click(filter().getByRole("button", { name: S.sessions.tags.showAll }));
  expect(filter().getAllByRole("button", { pressed: false })).toHaveLength(20);
  expect(
    filter().getByRole("button", { name: S.sessions.tags.showLess }).getAttribute("aria-expanded"),
  ).toBe("true");
  fireEvent.click(filter().getByRole("button", { name: "tag-19" }));
  fireEvent.click(filter().getByRole("button", { name: S.sessions.tags.showLess }));
  expect(filter().queryByRole("button", { name: "tag-19" })).toBeNull();
  expect(rowIds()).toHaveLength(1);
  fireEvent.click(filter().getByRole("button", { name: S.sessions.tags.clear }));
  fireEvent.click(filter().getByRole("button", { name: S.sessions.tags.showAll }));
  expect(filter().getByRole("button", { name: "tag-19" }).getAttribute("aria-pressed")).toBe(
    "false",
  );
});
it("allows tagging while streaming and keeps a newer reply when the tag response arrives", async () => {
  const f = await fixture();
  const saved = await f.create("Streaming", []);
  await f.open(saved.id);
  act(() => f.emitSession({ sessionId: saved.id, type: "started" }));
  act(() => f.emitSession({ sessionId: saved.id, type: "delta", text: "Working" }));
  expect(input().readOnly).toBe(false);
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.setTags>>>();
  f.sessions.setTags.mockReturnValueOnce(pending.promise);
  fireEvent.change(input(), { target: { value: "draft" } });
  fireEvent.keyDown(input(), { key: "Enter" });
  const tagged = await f.sessionStore.setTags(saved.id, ["draft"]);
  const reply = {
    id: "reply",
    role: "agent" as const,
    text: "New finished reply",
    createdAt: "2026-12-21T23:59:00.000Z",
  };
  await f.sessionStore.appendMessage(saved.id, reply);
  act(() => f.emitSession({ sessionId: saved.id, type: "done", message: reply }));
  await act(async () => pending.resolve({ ok: true, value: tagged }));
  expect(await within(screen.getByRole("log")).findByText(reply.text)).toBeTruthy();
  await filterAfterSave("draft");
  expect(screen.getByRole("button", { name: S.sessions.tags.remove("draft") })).toBeTruthy();
});

it("drops a stale selection in the first committed render, before effects tidy state", async () => {
  const f = await fixture();
  const saved = await f.create("First", ["draft"]);
  const frames: { selected: string[]; rows: string[] }[] = [];
  function Probe({ items }: { items: SessionSummary[] }) {
    const current = useSessionTagFilter(items);
    useLayoutEffect(() => {
      frames.push({
        selected: current.selected,
        rows: items.filter(current.matches).map((item) => item.id),
      });
    });
    return createElement("button", { onClick: () => current.toggle("draft") }, "draft");
  }
  const summary = sessionSummary(saved);
  const view = render(createElement(Probe, { items: [summary] }));
  fireEvent.click(screen.getByRole("button", { name: "draft" }));
  expect(frames.at(-1)?.selected).toEqual(["draft"]);
  frames.length = 0;
  view.rerender(createElement(Probe, { items: [{ ...summary, tags: undefined }] }));
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames) expect(frame).toEqual({ selected: [], rows: [saved.id] });
});
it("announces tag counts only after the current search has a response", async () => {
  const f = await fixture();
  await f.create("Draft", ["draft"]);
  await f.open();
  fireEvent.click(filter().getByRole("button", { name: "draft" }));
  expect(sidebar().getByText(S.sessions.tags.matches(1))).toBeTruthy();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  f.sessions.search.mockReturnValueOnce(pending.promise);
  vi.useFakeTimers();
  fireEvent.change(sidebar().getByRole("searchbox"), { target: { value: "Shared" } });
  const noTagCount = () => expect(sidebar().queryByText(/^\d+ sessions? match(?:es)?$/)).toBeNull();
  noTagCount();
  await act(() => vi.advanceTimersByTimeAsync(150));
  expect(f.sessions.search).toHaveBeenCalledOnce();
  noTagCount();
  const response = await f.sessionStore.search("Shared");
  await act(async () => pending.resolve({ ok: true, value: response }));
  expect(sidebar().getByText(S.sessions.tags.matches(1))).toBeTruthy();
  const next = deferred<Awaited<ReturnType<typeof f.sessions.search>>>();
  f.sessions.search.mockReturnValueOnce(next.promise);
  fireEvent.change(sidebar().getByRole("searchbox"), { target: { value: "Missing" } });
  noTagCount();
  await act(() => vi.advanceTimersByTimeAsync(150));
  noTagCount();
  await act(async () => next.resolve({ ok: true, value: { results: [], more: false } }));
  expect(sidebar().getByText(S.sessions.tags.matches(0))).toBeTruthy();
});
