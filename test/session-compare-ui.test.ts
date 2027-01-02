// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { SessionCompare } from "../ui/src/sessions/session-compare";
import { sessionComparePath, sessionPath } from "../ui/src/lib/hash-router";
import { mediumDateFormat } from "../ui/src/shared";
import { sessionSummary, type Session } from "../src/sessions/session.js";
import {
  compareSessions,
  MAX_COMPARE_CELLS,
  type TurnPair,
} from "../src/sessions/compare-sessions.js";
import { S } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";
import { button, installFakeBridge } from "./fake-bridge.js";

const text = S.sessions.compare;
const fakes: Awaited<ReturnType<typeof installFakeBridge>>[] = [];
const workers: FakeWorker[] = [];
class FakeWorker {
  onmessage?: (event: { data: TurnPair[] }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  constructor() {
    workers.push(this);
  }
  postMessage(sessions: [Session, Session]) {
    queueMicrotask(() => this.onmessage?.({ data: compareSessions(...sessions) }));
  }
}
beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => {
  cleanup();
  for (const fake of fakes.splice(0)) fake.sessionRunner.stopAll();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function saved(
  id: string,
  agentName: string,
  agentBackend: Session["agentBackend"],
  response = "same\nold\nlast",
): Session {
  const createdAt = id === "right" ? "2026-03-02T12:00:00.000Z" : "2026-01-01T12:00:00.000Z";
  return {
    id,
    agentId: agentName.toLowerCase(),
    agentName,
    agentBackend,
    title: `${id} title`,
    createdAt,
    updatedAt: createdAt,
    messages: [
      { id: `${id}-prompt`, role: "user", text: `${id} **prompt**`, createdAt },
      ...(response
        ? [{ id: `${id}-reply`, role: "agent" as const, text: response, createdAt }]
        : []),
    ],
  };
}

async function fixture(leftResponse?: string, rightResponse = "same\nnew\nlast") {
  const f = await installFakeBridge([], [{ name: "Fixture project", type: "code" }]);
  fakes.push(f);
  const left = saved("left", "Ada", "claude", leftResponse),
    right = saved("right", "Bob", "codex", rightResponse);
  const older = saved("older", "Grace", "gemini");
  left.projectId = (await f.projectStore.list())[0].id;
  const sessions = [left, older, right];
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: sessions.map((session) => sessionSummary(session)),
  });
  f.sessions.get.mockImplementation(async (id) => {
    const session = sessions.find((item) => item.id === id);
    return session ? { ok: true, value: session } : { ok: false, code: "storage" };
  });
  const open = (path = sessionComparePath(left.id, right.id)) => {
    history.replaceState(null, "", path);
    return render(createElement(App));
  };
  return { ...f, left, right, older, open };
}

it.each([
  { reply: false, running: false, sending: false, failed: false, disabled: true },
  { reply: true, running: false, sending: false, failed: false, disabled: false },
  { reply: true, running: false, sending: false, failed: true, disabled: false },
  { reply: true, running: true, sending: false, failed: false, disabled: true },
  { reply: true, running: false, sending: true, failed: false, disabled: true },
])("sets Compare availability for %j", async ({ reply, running, sending, failed, disabled }) => {
  const session = saved("left", "Ada", "claude", reply ? "reply" : "");
  if (failed) session.messages[1] = { ...session.messages[1], role: "agent", failed: true };
  const onCompare = vi.fn();
  render(
    createElement(SessionChat, {
      session,
      agentsReady: true,
      turn: { running, text: "" },
      sending,
      onSend: async () => true,
      error: false,
      onCompare,
    }),
  );
  const compare = button(text.button);
  expect(compare.disabled).toBe(disabled);
  await userEvent.setup().click(compare);
  if (disabled) expect(onCompare).not.toHaveBeenCalled();
  else expect(onCompare).toHaveBeenCalledWith(compare);
});

it("updates Compare availability when a live reply starts and finishes", async () => {
  const f = await fixture();
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  expect(button(text.button).disabled).toBe(false);
  act(() => f.emitSession({ sessionId: "left", type: "started" }));
  expect(button(text.button).disabled).toBe(true);
  act(() =>
    f.emitSession({
      sessionId: "left",
      type: "done",
      message: { id: "done", role: "agent", text: "Done", createdAt: f.left.createdAt },
    }),
  );
  expect(button(text.button).disabled).toBe(false);
});

it("lists only other sessions newest first with dates and filters by agent or title", async () => {
  const f = await fixture();
  f.right.updatedAt = "2026-04-02T12:00:00.000Z";
  f.older.updatedAt = "2026-05-02T12:00:00.000Z";
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [f.left, f.right, f.older].map(sessionSummary),
  });
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  await user.click(button(text.button));
  const dialog = within(screen.getByRole("dialog", { name: text.pickerTitle }));
  expect(
    dialog.getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent),
  ).toEqual(["Grace", "Bob"]);
  expect(dialog.queryByText(f.left.title)).toBeNull();
  const date = dialog.getByText(mediumDateFormat.format(new Date(f.right.updatedAt)));
  expect(date.getAttribute("datetime")).toBe(f.right.updatedAt);
  expect(dialog.queryByText(mediumDateFormat.format(new Date(f.right.createdAt)))).toBeNull();
  expect(document.activeElement).toBe(dialog.getByRole("searchbox", { name: text.filter }));
  await user.type(dialog.getByRole("searchbox"), "bOB");
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  expect(dialog.getByText("Bob")).toBeTruthy();
  await user.clear(dialog.getByRole("searchbox"));
  await user.type(dialog.getByRole("searchbox"), "OLDER TITLE");
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  expect(dialog.getByText("Grace")).toBeTruthy();
  await user.type(dialog.getByRole("searchbox"), "missing");
  expect(dialog.getByText(text.empty)).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledOnce();
});

it("filters the displayed preview of an untitled session case-insensitively", async () => {
  const f = await fixture();
  f.right.title = "";
  f.sessions.list.mockResolvedValue({
    ok: true,
    value: [f.left, f.right, f.older].map(sessionSummary),
  });
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  await user.click(button(text.button));
  const dialog = within(screen.getByRole("dialog"));
  const preview = sessionSummary(f.right).preview;
  expect(dialog.getByText(preview)).toBeTruthy();
  await user.type(dialog.getByRole("searchbox"), preview.toUpperCase());
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  expect(dialog.getByText(preview)).toBeTruthy();
});

it.each(["Escape", "Cancel"])("closes with %s and restores focus to Compare", async (method) => {
  const f = await fixture();
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  const trigger = button(text.button);
  await user.click(trigger);
  if (method === "Escape") await user.keyboard("{Escape}");
  else await user.click(button(text.cancel));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(trigger);
});

it("chooses a session, uses the full-width route, swaps sides and returns to the left session", async () => {
  const f = await fixture();
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  const trigger = button(text.button);
  await user.click(trigger);
  const restoreFocus = vi.spyOn(trigger, "focus");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /Bob right title/ }),
  );
  await screen.findByText(text.differences(1));
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: text.title })),
  );
  expect(restoreFocus).not.toHaveBeenCalled();
  expect(location.hash).toBe(sessionComparePath("left", "right"));
  expect(screen.getByRole("main").classList.contains("sessions-page")).toBe(true);
  expect(screen.queryByRole("complementary", { name: S.sessions.list })).toBeNull();
  expect(screen.getByRole("link", { name: S.nav.sessions }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("link", { name: text.back }).getAttribute("href")).toBe(
    sessionPath("left"),
  );
  await user.click(button(text.swap));
  await waitFor(() =>
    expect(
      within(screen.getByRole("main"))
        .getAllByRole("heading", { level: 2 })
        .slice(0, 2)
        .map((heading) => heading.textContent),
    ).toEqual(["Bob", "Ada"]),
  );
  expect(location.hash).toBe(sessionComparePath("right", "left"));
  expect(screen.getByRole("link", { name: text.back }).getAttribute("href")).toBe(
    sessionPath("right"),
  );
  await user.click(screen.getByRole("link", { name: text.back }));
  await screen.findByRole("heading", { name: f.right.title });
  expect(location.hash).toBe(sessionPath("right"));
});

it("renders headers, plain prompts and responses, aligned highlights, and a polite summary", async () => {
  const f = await fixture("same\n**old**\nlast", "same\n**new**\nlast");
  const view = f.open();
  await screen.findByText(text.differences(1));
  for (const value of ["Ada", "Bob"])
    expect(screen.getByRole("heading", { name: value })).toBeTruthy();
  for (const value of ["Claude", "Codex", "Fixture project", "left **prompt**", "right **prompt**"])
    expect(await within(screen.getByRole("main")).findByText(value)).toBeTruthy();
  const dates = [...view.container.querySelectorAll(".session-compare-header time")];
  expect(dates.map((date) => date.getAttribute("datetime"))).toEqual([
    f.left.createdAt,
    f.right.createdAt,
  ]);
  expect(view.container.querySelectorAll(".session-compare-removed")).toHaveLength(1);
  expect(view.container.querySelectorAll(".session-compare-added")).toHaveLength(1);
  expect(screen.getByText(text.removed).className).toBe("sr-only");
  expect(screen.getByText(text.added).className).toBe("sr-only");
  expect(screen.getByText("**old**").classList.contains("session-compare-removed")).toBe(true);
  expect(screen.getByText("**new**").classList.contains("session-compare-added")).toBe(true);
  expect(view.container.querySelector(".session-compare-line strong")).toBeNull();
  expect(screen.getByRole("status", { name: "" }).textContent).toBe(text.differences(1));
  expect(screen.getByRole("status", { name: "" }).hasAttribute("aria-live")).toBe(false);
  expect(screen.getByRole("status", { name: "" }).hasAttribute("aria-atomic")).toBe(false);
  expect(f.sessions.send).not.toHaveBeenCalled();
});

it("announces identical responses even when the prompts differ", async () => {
  const f = await fixture("Same\r\nresponse", "Same\nresponse");
  const view = f.open();
  await screen.findByText(text.identical);
  expect(
    view.container.querySelector(".session-compare-removed, .session-compare-added"),
  ).toBeNull();
});

it("marks failed replies, omits tools and notices, and shows unmatched turns", async () => {
  const f = await fixture();
  f.left.messages.push(
    { id: "notice", role: "notice", text: "Hidden notice", createdAt: f.left.createdAt },
    {
      id: "tool",
      role: "tool",
      text: "Hidden tool",
      createdAt: f.left.createdAt,
      tool: { name: "Read", type: "file", status: "ok", durationMs: 1 },
    },
    { id: "extra", role: "user", text: "Extra prompt", createdAt: f.left.createdAt },
    {
      id: "partial",
      role: "agent",
      text: "Partial reply",
      failed: true,
      createdAt: f.left.createdAt,
    },
  );
  f.open();
  await screen.findByText(text.noMatch);
  expect(screen.getByText("Extra prompt")).toBeTruthy();
  expect(screen.getByText("Partial reply")).toBeTruthy();
  expect(screen.getByText(text.failed)).toBeTruthy();
  expect(screen.queryByText("Hidden notice")).toBeNull();
  expect(screen.queryByText("Hidden tool")).toBeNull();
  expect(screen.getByText(text.differences(2))).toBeTruthy();
});

it("shows full oversized texts with a hint and does not claim they are identical", async () => {
  const large = Array(5001).fill("long response").join("\n");
  const f = await fixture(large, "short response");
  const view = f.open();
  await screen.findByText(text.tooLarge);
  expect(
    [...view.container.querySelectorAll(".session-compare-plain")].map(
      (element) => element.textContent,
    ),
  ).toEqual([large, "short response"]);
  expect(screen.getByText(text.incompleteCount)).toBeTruthy();
  expect(screen.queryByText(text.identical)).toBeNull();
  expect(
    view.container.querySelector(".session-compare-removed, .session-compare-added"),
  ).toBeNull();
});

it.each(["left", "right"])(
  "handles a load failure on the %s, with Retry and a back link",
  async (failedId) => {
    const f = await fixture();
    const normalGet = f.sessions.get.getMockImplementation()!;
    f.sessions.get.mockImplementation(async (id) =>
      id === failedId ? { ok: false, code: "storage" } : normalGet(id),
    );
    f.open();
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", text.loadError);
    expect(screen.getByRole("link", { name: text.back }).getAttribute("href")).toBe(
      sessionPath("left"),
    );
    f.sessions.get.mockImplementation(normalGet);
    await userEvent.setup().click(button(text.retry));
    await screen.findByText(text.differences(1));
    expect(f.sessions.get).toHaveBeenCalledTimes(4);
  },
);

it("waits for both sessions and ignores a stale load after the route changes", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.get>>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  const props = { leftId: "left", rightId: "right", projects: [], navigate: vi.fn() };
  const view = render(createElement(SessionCompare, props));
  expect(screen.getByRole("status")).toHaveProperty("textContent", text.loading);
  view.rerender(createElement(SessionCompare, { ...props, leftId: "right", rightId: "older" }));
  await screen.findByRole("heading", { name: "Grace" });
  await act(async () => pending.resolve({ ok: true, value: f.left }));
  expect(screen.queryByRole("heading", { name: "Ada" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Bob" })).toBeTruthy();
});

it("keeps the same single status node from loading through the comparison summary", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.get>>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  render(
    createElement(SessionCompare, {
      leftId: "left",
      rightId: "right",
      projects: [],
      navigate: vi.fn(),
    }),
  );
  const status = screen.getByRole("status");
  expect(status.textContent).toBe(text.loading);
  expect(screen.getAllByRole("status")).toHaveLength(1);
  await act(async () => pending.resolve({ ok: true, value: f.left }));
  await waitFor(() => expect(status.textContent).toBe(text.differences(1)));
  expect(screen.getByRole("status")).toBe(status);
  expect(screen.getAllByRole("status")).toHaveLength(1);
});

it("announces an incomplete summary when the whole comparison exceeds its budget", async () => {
  const f = await fixture();
  const lines = 2000,
    response = Array(lines).fill("same").join("\n");
  const allowed = MAX_COMPARE_CELLS / (lines * lines);
  for (const session of [f.left, f.right]) {
    session.messages = Array.from({ length: allowed + 1 }, (_, index) => [
      {
        id: `${index}-prompt`,
        role: "user" as const,
        text: `Question ${index}`,
        createdAt: session.createdAt,
      },
      {
        id: `${index}-reply`,
        role: "agent" as const,
        text: response,
        createdAt: session.createdAt,
      },
    ]).flat();
  }
  const view = render(
    createElement(SessionCompare, {
      leftId: "left",
      rightId: "right",
      projects: [],
      navigate: vi.fn(),
    }),
  );
  const status = screen.getByRole("status");
  await waitFor(() => expect(status.textContent).toBe(text.incompleteCount));
  expect(view.container.querySelectorAll(".session-compare-line")).toHaveLength(
    allowed * lines * 2,
  );
  expect(
    [...view.container.querySelectorAll(".session-compare-plain")].map(
      (element) => element.textContent,
    ),
  ).toEqual([response, response]);
  expect(screen.getByText(text.tooLarge)).toBeTruthy();
}, 15000);

it("retries a picker list failure without fetching another list when opening", async () => {
  const f = await fixture();
  f.sessions.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  await user.click(button(text.button));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(text.listError)).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledOnce();
  await user.click(dialog.getByRole("button", { name: text.retry }));
  expect(await dialog.findByText("Bob")).toBeTruthy();
  expect(f.sessions.list).toHaveBeenCalledTimes(2);
});

it("returns to the original session with browser Back", async () => {
  const f = await fixture();
  f.open(sessionPath("left"));
  await screen.findByRole("heading", { name: f.left.title });
  const user = userEvent.setup();
  await user.click(button(text.button));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /Bob right title/ }),
  );
  await screen.findByText(text.differences(1));
  act(() => history.back());
  await screen.findByRole("heading", { name: f.left.title });
  expect(location.hash).toBe(sessionPath("left"));
});

it("terminates pending comparison work on navigation and ignores its late result", async () => {
  const f = await fixture();
  vi.spyOn(FakeWorker.prototype, "postMessage").mockImplementation(() => {});
  const props = { leftId: "left", rightId: "right", projects: [], navigate: vi.fn() };
  const view = render(createElement(SessionCompare, props));
  await waitFor(() => expect(workers).toHaveLength(1));
  const first = workers[0];
  view.rerender(createElement(SessionCompare, { ...props, leftId: "right", rightId: "older" }));
  await waitFor(() => expect(workers).toHaveLength(2));
  expect(first.terminate).toHaveBeenCalledOnce();
  act(() => first.onmessage?.({ data: compareSessions(f.left, f.right) }));
  expect(screen.queryByRole("heading", { name: "Ada" })).toBeNull();
  act(() => workers[1].onmessage?.({ data: compareSessions(f.right, f.older) }));
  expect(screen.getByRole("heading", { name: "Grace" })).toBeTruthy();
  expect(workers[1].terminate).toHaveBeenCalledOnce();
});

it.each(["onerror", "onmessageerror"] as const)(
  "shows a comparison failure and allows retry after worker %s",
  async (event) => {
    const f = await fixture();
    vi.spyOn(FakeWorker.prototype, "postMessage").mockImplementationOnce(function (
      this: FakeWorker,
    ) {
      queueMicrotask(() => this[event]?.());
    });
    f.open();
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", text.comparisonError);
    expect(screen.queryByText(text.loadError)).toBeNull();
    expect(workers[0].terminate).toHaveBeenCalled();
    await userEvent.setup().click(button(text.retry));
    await screen.findByText(text.differences(1));
  },
);
