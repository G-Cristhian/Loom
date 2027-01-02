// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { SessionChat, STREAMING_MARKDOWN_INTERVAL_MS } from "../ui/src/sessions/session-chat";
import { screenCopy } from "../ui/src/screen-copy";
import { S } from "../src/strings.js";
import { sessionErrors } from "../src/agents/import-review.js";
import type { SessionErrorCode } from "../src/sessions/session.js";
import { normalizeSession } from "../src/sessions/session.js";
import { NEW_SESSION_ROUTE, parseSessionRoute, sessionPath } from "../ui/src/lib/hash-router";
import { installFakeBridge, button, select, textbox } from "./fake-bridge.js";
import { deferred, savedAgent, unsupportedAgent } from "./agent-fixtures.js";

const fakes: Awaited<ReturnType<typeof installFakeBridge>>[] = [];
afterEach(async () => {
  cleanup();
  for (const fake of fakes.splice(0)) fake.sessionRunner.stopAll();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function fixture(
  agents = [savedAgent()],
  projects: Parameters<typeof installFakeBridge>[1] = [],
) {
  const f = await installFakeBridge(agents, projects);
  fakes.push(f);
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const open = (path = "#/sessions") => {
    history.replaceState(null, "", path);
    return render(createElement(App));
  };
  const saved = (text = "First question") =>
    f.sessionStore.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text });
  return { ...f, open, saved };
}
it("parses session routes and shows the empty state and new session links", async () => {
  const f = await fixture([]);
  f.open();
  expect(parseSessionRoute("#/sessions")).toEqual({ id: "", editing: false });
  expect(parseSessionRoute(NEW_SESSION_ROUTE)?.id).toBe("new");
  expect(parseSessionRoute(sessionPath("example"))?.id).toBe("example");
  expect(await screen.findByRole("heading", { name: S.sessions.empty })).toBeTruthy();
  expect(screen.getByText(S.sessions.emptyHint)).toBeTruthy();
  expect(screen.getAllByRole("link", { name: S.sessions.newSession })).toHaveLength(2);
});
it("shows list loading, a safe error and a working retry", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.list>>>();
  f.sessions.list.mockReturnValueOnce(pending.promise);
  f.open();
  expect(screen.getByText(S.sessions.loading)).toBeTruthy();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(S.sessions.listError)).toBeTruthy();
  await userEvent.setup().click(button(S.common.retry));
  expect(await screen.findByRole("heading", { name: S.sessions.empty })).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
});
it("links the session's agent and project from its header, and leaves deleted ones out", async () => {
  const f = await fixture([savedAgent()], [{ type: "code", name: "App" }]);
  const saved = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    projectId: "app",
    text: "Linked",
  });
  const orphan = await f.sessionStore.create({
    agentId: "gone",
    agentName: "Gone",
    agentBackend: "claude",
    projectId: "removed",
    text: "Orphan",
  });
  const view = f.open(sessionPath(saved.id));
  const header = async (name: string) =>
    within((await screen.findByRole("heading", { name, level: 1 })).closest("header")!);
  const linked = await header("Linked");
  expect((await linked.findByRole("link", { name: "Ada" })).getAttribute("href")).toBe(
    "#/agents/ada",
  );
  expect((await linked.findByRole("link", { name: "App" })).getAttribute("href")).toBe(
    "#/projects/app",
  );
  view.unmount();
  f.open(sessionPath(orphan.id));
  const unlinked = await header("Orphan");
  expect(unlinked.getByText("Gone")).toBeTruthy();
  expect(unlinked.queryByRole("link")).toBeNull();
});
it("shows the recent overview, saved session titles, agent names and active rows", async () => {
  const f = await fixture();
  const saved = await f.saved();
  f.open();
  expect(await screen.findByRole("heading", { name: screenCopy.recent })).toBeTruthy();
  const list = within(screen.getByRole("complementary", { name: S.sessions.list }));
  const row = list.getByRole("link", { name: /^First question Ada / });
  await userEvent.setup().click(row);
  expect(await screen.findByRole("heading", { name: saved.title })).toBeTruthy();
  expect(row.getAttribute("aria-current")).toBe("page");
});
it("offers creation when the agent library is empty", async () => {
  const f = await fixture([]);
  f.open(NEW_SESSION_ROUTE);
  expect(await screen.findByText(S.sessions.noAgents)).toBeTruthy();
  expect(screen.getByRole("link", { name: S.sessions.createAgent }).getAttribute("href")).toBe(
    "#/agents/new",
  );
  expect(screen.queryByRole("combobox", { name: S.sessions.agent })).toBeNull();
});
it("requires an agent and nonblank text, disables GPT, and hides an empty project picker", async () => {
  const f = await fixture([savedAgent(), unsupportedAgent()]);
  f.open(NEW_SESSION_ROUTE);
  await screen.findByRole("combobox", { name: S.sessions.agent });
  const user = userEvent.setup();
  expect(button(S.sessions.send).disabled).toBe(true);
  expect(
    (
      screen.getByRole("option", {
        name: `API (${S.sessions.unsupportedAgent})`,
      }) as HTMLOptionElement
    ).disabled,
  ).toBe(true);
  expect(screen.queryByRole("combobox", { name: S.sessions.project })).toBeNull();
  await user.type(textbox(S.sessions.message), "Question");
  expect(button(S.sessions.send).disabled).toBe(true);
  await user.selectOptions(select(S.sessions.agent), "ada");
  expect(button(S.sessions.send).disabled).toBe(false);
  await user.clear(textbox(S.sessions.message));
  await user.type(textbox(S.sessions.message), "  ");
  expect(button(S.sessions.send).disabled).toBe(true);
});
it("offers saved projects with No project selected by default", async () => {
  const f = await fixture([savedAgent()], [{ name: "App", type: "code" }]);
  f.open(NEW_SESSION_ROUTE);
  const picker = await screen.findByRole("combobox", { name: S.sessions.project });
  expect((picker as HTMLSelectElement).value).toBe("");
  expect(screen.getByRole("option", { name: S.sessions.noProject })).toBeTruthy();
  expect(screen.getByRole("option", { name: "App" })).toBeTruthy();
});
it("creates a session, moves to chat, streams with a pulse, labels the agent and copies a finished reply", async () => {
  const f = await fixture();
  f.open(NEW_SESSION_ROUTE);
  const user = userEvent.setup();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await user.selectOptions(select(S.sessions.agent), "ada");
  await user.type(textbox(S.sessions.message), "Explain this");
  await user.click(button(S.sessions.send));
  expect(await screen.findByRole("heading", { name: "Explain this" })).toBeTruthy();
  expect(location.hash).toMatch(/^#\/sessions\/[a-z0-9-]+$/);
  expect(screen.queryByRole("heading", { name: S.sessions.launcher })).toBeNull();
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  expect(textbox(S.sessions.message).disabled).toBe(true);
  await act(async () =>
    f.sessionSpawn.line({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "A streamed reply" },
      },
    }),
  );
  const feed = within(screen.getByRole("log", { name: S.sessions.feed }));
  expect(await feed.findByText("A streamed reply")).toBeTruthy();
  expect(feed.getByText("Ada")).toBeTruthy();
  expect(feed.getByRole("status", { name: S.sessions.running }).className).toBe("session-pulse");
  await act(async () =>
    f.sessionSpawn.line({ type: "result", subtype: "success", result: "A complete reply" }),
  );
  expect(await feed.findByText("A complete reply")).toBeTruthy();
  expect(screen.queryByRole("status", { name: S.sessions.running })).toBeNull();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await user.click(button(S.sessions.copy));
  expect(copy).toHaveBeenCalledWith("A complete reply");
  expect(button(S.sessions.copied)).toBeTruthy();
  expect(textbox(S.sessions.message).disabled).toBe(false);
});
it("lets the user stop a running chat with the keyboard and keeps its partial reply", async () => {
  const f = await fixture();
  f.open(NEW_SESSION_ROUTE);
  const user = userEvent.setup();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await user.selectOptions(select(S.sessions.agent), "ada");
  await user.type(textbox(S.sessions.message), "Work");
  await user.click(button(S.sessions.send));
  await screen.findByRole("heading", { name: "Work" });
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () =>
    f.sessionSpawn.line({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text: "Partial work" } },
    }),
  );
  const stop = button(S.sessions.stop);
  stop.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(f.sessions.stop).toHaveBeenCalledOnce());
  expect(await screen.findByText(S.sessions.stopped)).toBeTruthy();
  expect(screen.getByText("Partial work")).toBeTruthy();
  expect(screen.queryByRole("button", { name: S.sessions.stop })).toBeNull();
  expect(textbox(S.sessions.message).disabled).toBe(false);
});
it.each(["notConnected", "projectFolderUnavailable"] as const)(
  "keeps early %s events when the send response arrives after the event",
  async (code) => {
    const f = await fixture();
    f.open(NEW_SESSION_ROUTE);
    const user = userEvent.setup();
    await screen.findByRole("combobox", { name: S.sessions.agent });
    f.sessions.send.mockImplementationOnce(async (_id, input) => {
      const session = await f.sessionStore.create({
        ...input,
        agentName: "Ada",
        agentBackend: "claude",
      });
      f.emitSession({ sessionId: session.id, type: "started" });
      f.emitSession({ sessionId: session.id, type: "error", code });
      return { ok: true, value: { sessionId: session.id } };
    });
    await user.selectOptions(select(S.sessions.agent), "ada");
    await user.type(textbox(S.sessions.message), "Early failure");
    await user.click(button(S.sessions.send));
    expect(await screen.findByText(S.sessions.errors[code])).toBeTruthy();
    expect(screen.queryByRole("button", { name: S.sessions.stop })).toBeNull();
    expect(textbox(S.sessions.message).disabled).toBe(false);
  },
);
it.each([
  "notInstalled",
  "notConnected",
  "unsupported",
  "failed",
  "timeout",
  "busy",
  "projectFolderUnavailable",
] as SessionErrorCode[])("shows the %s error and a Backend link when applicable", async (code) => {
  const f = await fixture();
  const session = await f.saved();
  f.open(sessionPath(session.id));
  await screen.findByRole("heading", { name: session.title });
  await act(async () => f.emitSession({ sessionId: session.id, type: "error", code }));
  expect(await screen.findByText(sessionErrors[code])).toBeTruthy();
  if (code === "notConnected" || code === "notInstalled")
    expect(screen.getByRole("link", { name: S.sessions.backend }).getAttribute("href")).toBe(
      "#/agents/ada/edit",
    );
  else expect(screen.queryByRole("link", { name: S.sessions.backend })).toBeNull();
});
it("shows deleted agents read-only with their saved name and partial-reply notice", async () => {
  const f = await fixture([]);
  const session = await f.saved();
  await f.sessionStore.appendMessage(session.id, {
    id: "reply",
    role: "agent",
    text: "Partial",
    failed: true,
    createdAt: new Date().toISOString(),
  });
  f.open(sessionPath(session.id));
  expect(await screen.findByText(S.sessions.deletedAgent)).toBeTruthy();
  expect(screen.getByText(S.sessions.incomplete)).toBeTruthy();
  expect(within(screen.getByRole("log")).getByText("Ada")).toBeTruthy();
  expect(textbox(S.sessions.message).disabled).toBe(true);
  expect(button(S.sessions.send).disabled).toBe(true);
});
it("retries a session load failure", async () => {
  const f = await fixture();
  const session = await f.saved();
  f.sessions.get.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(sessionPath(session.id));
  expect(await screen.findByText(S.sessions.loadError)).toBeTruthy();
  await userEvent.setup().click(button(S.common.retry));
  expect(await screen.findByRole("heading", { name: session.title })).toBeTruthy();
});
it("Enter sends, Shift+Enter inserts a newline, and failed saves preserve the draft", async () => {
  const f = await fixture();
  const session = await f.saved();
  f.open(sessionPath(session.id));
  await screen.findByRole("heading", { name: session.title });
  const user = userEvent.setup();
  await user.type(textbox(S.sessions.message), "One{Shift>}{Enter}{/Shift}Two");
  expect(textbox(S.sessions.message).value).toBe("One\nTwo");
  expect(f.sessions.send).not.toHaveBeenCalled();
  f.sessions.send.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.keyboard("{Enter}");
  expect(await screen.findByText(S.sessions.errors.failed)).toBeTruthy();
  expect(textbox(S.sessions.message).value).toBe("One\nTwo");
  expect(f.sessions.send).toHaveBeenCalledWith(session.id, { agentId: "ada", text: "One\nTwo" });
});
it("retains running state when navigating away and back", async () => {
  const f = await fixture();
  const session = await f.saved();
  f.open(sessionPath(session.id));
  await screen.findByRole("heading", { name: session.title });
  const user = userEvent.setup();
  await act(async () => f.emitSession({ sessionId: session.id, type: "started" }));
  await user.click(screen.getByRole("link", { name: S.nav.projects }));
  await act(async () =>
    f.emitSession({ sessionId: session.id, type: "delta", text: "While away" }),
  );
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await user.click(
    await within(screen.getByRole("complementary", { name: S.sessions.list })).findByRole("link", {
      name: /^First question Ada /,
    }),
  );
  expect(await screen.findByText("While away")).toBeTruthy();
  expect(textbox(S.sessions.message).disabled).toBe(true);
});
it("follows streaming content until the reader scrolls up, and resumes at the bottom", async () => {
  const f = await fixture();
  const session = await f.saved();
  const props = {
    session,
    agent: savedAgent(),
    agentsReady: true,
    sending: false,
    onSend: vi.fn(async () => true),
    error: false,
    turn: { running: true, text: "First" },
  };
  vi.useFakeTimers();
  const view = render(createElement(SessionChat, props));
  const feed = screen.getByRole("log");
  Object.defineProperties(feed, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 200 },
  });
  view.rerender(
    createElement(SessionChat, { ...props, turn: { ...props.turn, text: "First next" } }),
  );
  expect(feed.scrollTop).not.toBe(1000);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(STREAMING_MARKDOWN_INTERVAL_MS);
  });
  act(() => vi.advanceTimersToNextFrame());
  expect(feed.scrollTop).toBe(1000);
  feed.scrollTop = 100;
  fireEvent.scroll(feed);
  view.rerender(
    createElement(SessionChat, { ...props, turn: { ...props.turn, text: "First next more" } }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(STREAMING_MARKDOWN_INTERVAL_MS);
  });
  act(() => vi.advanceTimersToNextFrame());
  expect(feed.scrollTop).toBe(100);
  feed.scrollTop = 800;
  fireEvent.scroll(feed);
  view.rerender(
    createElement(SessionChat, { ...props, turn: { ...props.turn, text: "First next more end" } }),
  );
  expect(feed.scrollTop).not.toBe(1000);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(STREAMING_MARKDOWN_INTERVAL_MS);
  });
  act(() => vi.advanceTimersToNextFrame());
  expect(feed.scrollTop).toBe(1000);
});

it("keeps the launcher and draft when the saved agent becomes unsupported", async () => {
  const f = await fixture();
  f.open(NEW_SESSION_ROUTE);
  const user = userEvent.setup();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await user.selectOptions(select(S.sessions.agent), "ada");
  await user.type(textbox(S.sessions.message), "Keep my question");
  f.sessions.send.mockResolvedValueOnce({ ok: true, value: { error: "unsupported" } });
  await user.click(button(S.sessions.send));
  expect(await screen.findByText(S.sessions.errors.unsupported)).toBeTruthy();
  expect(location.hash).toBe(NEW_SESSION_ROUTE);
  expect(textbox(S.sessions.message).value).toBe("Keep my question");
  expect(f.sessions.get).not.toHaveBeenCalled();
});
it("does not refetch on started or done, appends the reply locally, and patches the summary order", async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await f.saved("First");
  vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
  await f.saved("Second");
  f.open(sessionPath(first.id));
  await screen.findByRole("heading", { name: "First" });
  const list = within(screen.getByRole("complementary", { name: S.sessions.list }));
  await waitFor(() => expect(list.getAllByRole("listitem")[0].textContent).toContain("Second"));
  await act(async () => f.emitSession({ sessionId: first.id, type: "started" }));
  expect(f.sessions.get).toHaveBeenCalledOnce();
  expect(f.sessions.list).toHaveBeenCalledOnce();
  await act(async () =>
    f.emitSession({
      sessionId: first.id,
      type: "done",
      message: {
        id: "reply",
        role: "agent",
        text: "Completed locally",
        createdAt: "2026-01-03T00:00:00.000Z",
      },
    }),
  );
  expect(await screen.findByText("Completed locally")).toBeTruthy();
  expect(list.getAllByRole("listitem")[0].textContent).toContain("First");
  expect(f.sessions.get).toHaveBeenCalledOnce();
  expect(f.sessions.list).toHaveBeenCalledOnce();
});
it("fetches once after a successful send and uses one guard for repeated submissions", async () => {
  const f = await fixture();
  const saved = await f.saved();
  f.open(sessionPath(saved.id));
  await screen.findByRole("heading", { name: saved.title });
  await userEvent.setup().type(textbox(S.sessions.message), "Next question");
  const form = textbox(S.sessions.message).closest("form")!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  expect(await within(screen.getByRole("log")).findByText("Next question")).toBeTruthy();
  expect(f.sessions.send).toHaveBeenCalledOnce();
  expect(f.sessions.get).toHaveBeenCalledTimes(2);
  expect(f.sessions.list).toHaveBeenCalledOnce();
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () =>
    f.sessionSpawn.line({ type: "result", subtype: "success", result: "Answer" }),
  );
  await screen.findByText("Answer");
  expect(f.sessions.get).toHaveBeenCalledTimes(2);
  expect(f.sessions.list).toHaveBeenCalledOnce();
});
it("refetches once on error to recover the saved user message and partial reply", async () => {
  const f = await fixture();
  const saved = await f.saved();
  f.open(sessionPath(saved.id));
  await screen.findByRole("heading", { name: saved.title });
  const now = new Date().toISOString();
  await f.sessionStore.appendMessage(saved.id, {
    id: "user-next",
    role: "user",
    text: "Saved question",
    createdAt: now,
  });
  await f.sessionStore.appendMessage(saved.id, {
    id: "partial",
    role: "agent",
    text: "Saved partial",
    failed: true,
    createdAt: now,
  });
  await act(async () => f.emitSession({ sessionId: saved.id, type: "error", code: "failed" }));
  expect(await screen.findByText("Saved partial")).toBeTruthy();
  expect(screen.getByText("Saved question")).toBeTruthy();
  expect(f.sessions.get).toHaveBeenCalledTimes(2);
  expect(f.sessions.list).toHaveBeenCalledOnce();
});
it("applies append and replace deltas without relying on the saved backend", async () => {
  const f = await fixture();
  const saved = await f.saved();
  f.open(sessionPath(saved.id));
  await screen.findByRole("heading", { name: saved.title });
  const feed = within(screen.getByRole("log"));
  await act(async () => {
    f.emitSession({ sessionId: saved.id, type: "started" });
    f.emitSession({ sessionId: saved.id, type: "delta", text: "One" });
    f.emitSession({ sessionId: saved.id, type: "delta", text: " two" });
  });
  expect(await feed.findByText("One two")).toBeTruthy();
  await act(async () =>
    f.emitSession({ sessionId: saved.id, type: "delta", text: "Replacement", replace: true }),
  );
  expect(await feed.findByText("Replacement")).toBeTruthy();
  expect(feed.queryByText("One two")).toBeNull();
  await act(async () => f.emitSession({ sessionId: saved.id, type: "delta", text: " next" }));
  expect(await feed.findByText("Replacement next")).toBeTruthy();
  await act(async () =>
    f.emitSession({ sessionId: saved.id, type: "delta", text: "", replace: true }),
  );
  await waitFor(() => expect(feed.queryByText("Replacement next")).toBeNull());
  expect(f.sessions.get).toHaveBeenCalledOnce();
  expect(f.sessions.list).toHaveBeenCalledOnce();
});
it("keeps a completed reply when it arrives during a pending session fetch", async () => {
  const f = await fixture();
  const saved = await f.saved();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.get>>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  f.open(sessionPath(saved.id));
  await act(async () =>
    f.emitSession({
      sessionId: saved.id,
      type: "done",
      message: {
        id: "early-reply",
        role: "agent",
        text: "Early answer",
        createdAt: new Date().toISOString(),
      },
    }),
  );
  await act(async () => pending.resolve({ ok: true, value: saved }));
  expect(await screen.findByText("Early answer")).toBeTruthy();
  expect(f.sessions.get).toHaveBeenCalledOnce();
});
it.each(["#/sessions/new", "#/agents/ada/edit", "#/projects/example", "#/teams/example"])(
  "marks the section link current for %s",
  async (path) => {
    const f = await fixture();
    f.open(path);
    const section = path.split("/")[1] as "sessions" | "agents" | "projects" | "teams";
    expect(screen.getByRole("link", { name: S.nav[section] }).getAttribute("aria-current")).toBe(
      "page",
    );
  },
);

it("renders saved notices as muted single lines without agent labels or Copy buttons", async () => {
  const f = await fixture();
  const notice = S.contextFiles.skippedMissing("/fixture/missing.md");
  const saved = await f.sessionStore.create(
    { agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "My question" },
    [notice],
  );
  f.open(sessionPath(saved.id));
  const feed = within(await screen.findByRole("log", { name: S.sessions.feed }));
  const line = await feed.findByText(notice);
  expect(line.tagName).toBe("P");
  expect(line.classList.contains("text-muted-foreground")).toBe(true);
  expect(line.classList.contains("shrink-0")).toBe(true);
  expect(line.classList.contains("text-sm")).toBe(true);
  expect(line.classList.contains("truncate")).toBe(true);
  expect(feed.queryByText("Ada")).toBeNull();
  expect(feed.queryByRole("button", { name: S.sessions.copy })).toBeNull();
  expect(feed.getByText("My question")).toBeTruthy();
  const rows = within(screen.getByRole("complementary", { name: S.sessions.list }));
  expect(await rows.findByRole("link", { name: /^My question Ada / })).toBeTruthy();
  expect(rows.queryByText(notice)).toBeNull();
});

it.each(["new", "saved"])(
  "blocks a %s Gemini session without a saved key and links to Settings",
  async (kind) => {
    const f = await fixture([
      savedAgent({ backend: { id: "gemini", model: "gemini-3.8-flash", authMethod: "cli" } }),
    ]);
    let path = NEW_SESSION_ROUTE;
    if (kind === "saved") {
      const session = await f.sessionStore.create({
        agentId: "ada",
        agentName: "Ada",
        agentBackend: "gemini",
        text: "Question",
      });
      path = sessionPath(session.id);
    }
    f.open(path);
    if (kind === "new")
      await userEvent
        .setup()
        .selectOptions(await screen.findByRole("combobox", { name: S.sessions.agent }), "ada");
    expect(await screen.findByText(S.sessions.gemini.notConnected)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: S.sessions.gemini.settings }).getAttribute("href"),
    ).toBe("#/settings");
    expect(button(S.sessions.send).disabled).toBe(true);
    expect(textbox(S.sessions.message).disabled).toBe(true);
    expect(f.sessions.send).not.toHaveBeenCalled();
    expect(f.sessionSpawn.start).not.toHaveBeenCalled();
  },
);

it.each([
  ["new", "rejected"],
  ["saved", "rejected"],
  ["new", "failed"],
  ["saved", "failed"],
])(
  "retries a %s Gemini session's %s connection check before enabling its composer",
  async (kind, failure) => {
    const f = await fixture([
      savedAgent({ backend: { id: "gemini", model: "gemini-3.8-flash", authMethod: "cli" } }),
    ]);
    await f.gemini.save("test-key-123");
    let path = NEW_SESSION_ROUTE;
    if (kind === "saved") {
      const session = await f.sessionStore.create({
        agentId: "ada",
        agentName: "Ada",
        agentBackend: "gemini",
        text: "Question",
      });
      path = sessionPath(session.id);
    }
    if (failure === "rejected")
      f.gemini.status.mockRejectedValueOnce(new Error("fake status failure"));
    else f.gemini.status.mockResolvedValueOnce({ ok: false, code: "storage" });
    const pending = deferred<Awaited<ReturnType<typeof f.gemini.status>>>();
    f.gemini.status.mockReturnValueOnce(pending.promise);
    f.open(path);
    const user = userEvent.setup();
    if (kind === "new")
      await user.selectOptions(
        await screen.findByRole("combobox", { name: S.sessions.agent }),
        "ada",
      );
    expect(await screen.findByText(S.settings.geminiKey.loadError)).toBeTruthy();
    expect(textbox(S.sessions.message).disabled).toBe(true);
    expect(button(S.sessions.send).disabled).toBe(true);
    await user.click(button(S.common.retry));
    await waitFor(() => expect(f.gemini.status).toHaveBeenCalledTimes(2));
    expect(textbox(S.sessions.message).disabled).toBe(true);
    await act(async () =>
      pending.resolve({ ok: true, value: { keychainAvailable: true, connected: true } }),
    );
    await waitFor(() => expect(textbox(S.sessions.message).disabled).toBe(false));
    expect(screen.queryByText(S.settings.geminiKey.loadError)).toBeNull();
    expect(screen.queryByRole("button", { name: S.common.retry })).toBeNull();
    await user.type(textbox(S.sessions.message), "Try again");
    expect(button(S.sessions.send).disabled).toBe(false);
    expect(f.sessions.send).not.toHaveBeenCalled();
  },
);

it("shows the Gemini install message and opens only the main-process install guide", async () => {
  const f = await fixture([
    savedAgent({ backend: { id: "gemini", model: "gemini-3.8-flash", authMethod: "cli" } }),
  ]);
  await f.gemini.save("test-key-123");
  f.geminiFake.onPath.mockReturnValue(undefined);
  f.open(NEW_SESSION_ROUTE);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByRole("combobox", { name: S.sessions.agent }), "ada");
  await waitFor(() => expect(textbox(S.sessions.message).disabled).toBe(false));
  await user.type(textbox(S.sessions.message), "Question");
  await user.click(button(S.sessions.send));
  expect(await screen.findByText(S.sessions.gemini.notInstalled)).toBeTruthy();
  expect(textbox(S.sessions.message).disabled).toBe(true);
  expect(button(S.sessions.send).disabled).toBe(true);
  const link = screen.getByRole("link", { name: S.sessions.gemini.install });
  expect(link.getAttribute("href")).toBe("https://github.com/google-gemini/gemini-cli");
  await user.click(link);
  expect(f.gemini.openInstallGuide).toHaveBeenCalledExactlyOnceWith();
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://github.com/google-gemini/gemini-cli",
  );
  expect(f.sessionSpawn.start).not.toHaveBeenCalled();
  f.gemini.openInstallGuide.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(link);
  expect(await screen.findByText(S.backend.cli.installError)).toBeTruthy();
});

it("disables Gemini sends if the key disappears after the launcher's connection check", async () => {
  const f = await fixture([
    savedAgent({ backend: { id: "gemini", model: "gemini-3.8-flash", authMethod: "cli" } }),
  ]);
  await f.gemini.save("test-key-123");
  f.open(NEW_SESSION_ROUTE);
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByRole("combobox", { name: S.sessions.agent }), "ada");
  await waitFor(() => expect(textbox(S.sessions.message).disabled).toBe(false));
  await user.type(textbox(S.sessions.message), "Question");
  await f.gemini.remove();
  await user.click(button(S.sessions.send));
  expect(await screen.findByText(S.sessions.gemini.notConnected)).toBeTruthy();
  expect(button(S.sessions.send).disabled).toBe(true);
  expect(f.sessionSpawn.start).not.toHaveBeenCalled();
});

it("allows a Gemini session to recover through Settings after its key was removed", async () => {
  const f = await fixture([
    savedAgent({ backend: { id: "gemini", model: "gemini-3.8-flash", authMethod: "cli" } }),
  ]);
  const saved = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "gemini",
    text: "Question",
  });
  f.open(sessionPath(saved.id));
  const user = userEvent.setup();
  await screen.findByText(S.sessions.gemini.notConnected);
  await act(async () => {
    f.emitSession({ sessionId: saved.id, type: "error", code: "notConnected" });
  });
  await user.click(screen.getByRole("link", { name: S.sessions.gemini.settings }));
  const section = within(await screen.findByRole("region", { name: S.settings.gemini }));
  await user.type(await section.findByLabelText(S.settings.geminiKey.label), "test-key-123");
  await user.click(section.getByRole("button", { name: S.settings.geminiKey.save }));
  await section.findByText(S.settings.geminiKey.connected);
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await user.click(
    await within(screen.getByRole("complementary", { name: S.sessions.list })).findByRole("link", {
      name: /^Question Ada /,
    }),
  );
  await waitFor(() => expect(textbox(S.sessions.message).disabled).toBe(false));
  expect(screen.queryByText(S.sessions.gemini.notConnected)).toBeNull();
  await user.type(textbox(S.sessions.message), "Try again");
  await user.click(button(S.sessions.send));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () => {
    f.sessionSpawn.line({ type: "message", role: "assistant", content: "Recovered" });
    f.sessionSpawn.line({ type: "result", status: "success" });
  });
  await screen.findByText("Recovered");
  await waitFor(() => expect(f.sessionRunner.busy()).toBe(false));
});

it("reloads the Sessions list when a scheduled session starts outside the renderer", async () => {
  const f = await fixture();
  f.open();
  await screen.findByRole("heading", { name: S.sessions.empty });
  const saved = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Scheduled prompt",
    title: "Morning review",
  });
  act(() => f.emitSession({ type: "started", sessionId: saved.id }));
  const row = await within(screen.getByRole("complementary", { name: S.sessions.list })).findByRole(
    "link",
    { name: /^Morning review Ada Scheduled prompt/ },
  );
  expect(row.getAttribute("href")).toBe(sessionPath(saved.id));
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
  await userEvent.setup().click(row);
  await screen.findByRole("heading", { name: "Morning review" });
});

it("formats every agent reply, preserves plain messages and notices, and toggles source while streaming", async () => {
  const f = await fixture();
  const userText = "# User heading\n\n**User text**";
  const notice = "**Notice** with `code`";
  const saved = await f.sessionStore.create(
    { agentId: "ada", agentName: "Ada", agentBackend: "claude", text: userText },
    [notice],
  );
  const raw = "## Saved reply\n\n**Bold reply**  \n\n  trailing spaces  \n";
  const partial = "*Partial reply*";
  for (const [id, text, failed] of [
    ["reply", raw, false],
    ["partial", partial, true],
  ] as const) {
    await f.sessionStore.appendMessage(saved.id, {
      id,
      role: "agent",
      text,
      createdAt: saved.createdAt,
      ...(failed ? { failed: true } : {}),
    });
  }
  f.open(sessionPath(saved.id));
  const feed = await screen.findByRole("log");
  const log = within(feed);
  expect(await log.findByRole("heading", { name: "Saved reply", level: 2 })).toBeTruthy();
  expect(log.getByText("Bold reply").tagName).toBe("STRONG");
  expect(log.getByText("Partial reply").tagName).toBe("EM");
  expect(log.getByText(S.sessions.incomplete)).toBeTruthy();
  expect(feed.querySelector(".session-user")?.textContent).toBe(userText);
  expect(log.getByText(notice).tagName).toBe("P");
  expect(log.queryByRole("heading", { name: "User heading" })).toBeNull();
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const replies = () => [...feed.querySelectorAll(".session-reply")];
  await user.click(within(replies()[0] as HTMLElement).getByRole("button"));
  expect(copy).toHaveBeenLastCalledWith(raw);
  const streaming = "### Streaming reply\n\n*Live text*";
  await act(async () => {
    f.emitSession({ sessionId: saved.id, type: "started" });
    f.emitSession({ sessionId: saved.id, type: "delta", text: streaming });
  });
  expect(await log.findByRole("heading", { name: "Streaming reply", level: 3 })).toBeTruthy();
  expect(log.getByText("Live text").tagName).toBe("EM");
  expect(button(S.sessions.viewSource).getAttribute("aria-pressed")).toBe("false");
  await user.click(button(S.sessions.viewSource));
  expect(button(S.sessions.viewFormatted).getAttribute("aria-pressed")).toBe("true");
  expect(feed.querySelector(".markdown-reply")).toBeNull();
  expect(replies().map((reply) => reply.querySelector(".profile-text")?.textContent)).toEqual([
    raw,
    partial,
    streaming,
  ]);
  await user.click(within(replies()[0] as HTMLElement).getByRole("button"));
  expect(copy).toHaveBeenCalledTimes(2);
  expect(copy).toHaveBeenLastCalledWith(raw);
  await act(async () => f.emitSession({ sessionId: saved.id, type: "delta", text: " more" }));
  expect(replies()[2].querySelector(".profile-text")?.textContent).toBe(streaming + " more");
  await user.click(button(S.sessions.viewFormatted));
  expect(button(S.sessions.viewSource).getAttribute("aria-pressed")).toBe("false");
  await waitFor(() => expect(feed.querySelectorAll(".markdown-reply")).toHaveLength(3));
  expect(log.getByRole("heading", { name: "Saved reply" })).toBeTruthy();
  expect(await log.findByRole("heading", { name: "Streaming reply" })).toBeTruthy();
  expect(log.getByText("Partial reply").tagName).toBe("EM");
  expect(feed.querySelector(".session-user")?.textContent).toBe(userText);
  expect(log.getByText(notice).tagName).toBe("P");
});

it("resets View source when another session is opened, including when returning", async () => {
  const f = await fixture();
  const first = await f.saved("First");
  const second = await f.saved("Second");
  for (const saved of [first, second])
    await f.sessionStore.appendMessage(saved.id, {
      id: "reply",
      role: "agent",
      text: "**Formatted answer**",
      createdAt: saved.createdAt,
    });
  f.open(sessionPath(first.id));
  await screen.findByRole("heading", { name: "First" });
  const user = userEvent.setup();
  await user.click(button(S.sessions.viewSource));
  for (const title of ["Second", "First"]) {
    await user.click(
      within(screen.getByRole("complementary", { name: S.sessions.list })).getByRole("link", {
        name: new RegExp(`^${title} Ada `),
      }),
    );
    await screen.findByRole("heading", { name: title });
    expect(button(S.sessions.viewSource).getAttribute("aria-pressed")).toBe("false");
    expect((await within(screen.getByRole("log")).findByText("Formatted answer")).tagName).toBe(
      "STRONG",
    );
  }
});

it("loads Markdown from an existing session file without writing it", async () => {
  const f = await fixture();
  const original = await fs.readFile(
    join(process.cwd(), "test/fixtures/markdown-session.json"),
    "utf8",
  );
  const saved = normalizeSession(JSON.parse(original));
  const folder = join(f.root, "sessions", saved.id);
  const file = join(folder, "session.json");
  await fs.mkdir(folder);
  await fs.writeFile(file, original);
  const before = await fs.stat(file);
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  f.open(sessionPath(saved.id));
  const feed = within(await screen.findByRole("log"));
  expect(await feed.findByRole("heading", { name: "Saved Markdown" })).toBeTruthy();
  expect(feed.getByText("Existing reply").tagName).toBe("STRONG");
  const user = userEvent.setup();
  await user.click(button(S.sessions.viewSource));
  expect(
    feed.getByText(saved.messages[1].text, { exact: true, normalizer: (text) => text }),
  ).toBeTruthy();
  await user.click(button(S.sessions.viewFormatted));
  expect(await feed.findByRole("heading", { name: "Saved Markdown" })).toBeTruthy();
  expect(await fs.readFile(file, "utf8")).toBe(original);
  const after = await fs.stat(file);
  expect([after.mtimeMs, after.ctimeMs, after.ino]).toEqual([
    before.mtimeMs,
    before.ctimeMs,
    before.ino,
  ]);
  expect(write).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
  expect(f.sessions.send).not.toHaveBeenCalled();
});

it("hides the Gemini install guide in a browser", async () => {
  const { SessionError } = await import("../ui/src/sessions/session-chat");
  Object.defineProperty(window, "loom", { configurable: true, value: { isWebBrowser: true } });
  render(createElement(SessionError, { code: "notInstalled", agentId: "ada", backend: "gemini" }));
  expect(screen.queryByText(S.sessions.gemini.install)).toBeNull();
});
