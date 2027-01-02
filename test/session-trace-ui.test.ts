// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SessionTraceView, TraceTimeline } from "../ui/src/sessions/session-trace-view";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { useSessionEvents } from "../ui/src/sessions/use-session-events";
import type { SessionTrace } from "../src/sessions/session-trace.js";
import type { Session, SessionEvent } from "../src/sessions/session.js";
import type { SessionBridge } from "../src/sessions/bridge.js";
import { S } from "../src/strings.js";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("shows an empty state for older sessions", () => {
  render(createElement(TraceTimeline, { trace: null }));
  expect(screen.getByText(S.sessions.trace.empty)).toBeTruthy();
});
it("shows a timeline and expands a tool's input and output", async () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  const trace: SessionTrace = {
    version: 1,
    sessionId: "s",
    startedAt: stamp,
    end: { reason: "finished" },
    steps: [
      {
        kind: "model",
        startedAt: stamp,
        endedAt: stamp,
        durationMs: 100,
        tokensIn: 10,
        tokensOut: 5,
      },
      {
        kind: "tool",
        name: "Search",
        input: "test query",
        output: "result text",
        startedAt: stamp,
        endedAt: stamp,
        durationMs: 42,
      },
    ],
  };
  const user = userEvent.setup();
  render(createElement(TraceTimeline, { trace }));
  expect(screen.getByText("15 tokens")).toBeTruthy();
  const row = screen.getByText("Tool used: Search").closest("details")!;
  expect(row.open).toBe(false);
  await user.click(screen.getByText("Tool used: Search"));
  expect(row.open).toBe(true);
  expect(screen.getByText("test query")).toBeTruthy();
  expect(screen.getByText("result text")).toBeTruthy();
});

it("explains truncated traces and displays the end reason", () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  render(
    createElement(TraceTimeline, {
      trace: {
        version: 1,
        sessionId: "s",
        startedAt: stamp,
        end: { reason: "limit", limit: "Time limit" },
        truncated: true,
        steps: [],
      },
    }),
  );
  expect(
    screen.getByText("Later steps were not recorded because this session is very long."),
  ).toBeTruthy();
  expect(screen.getByText("Limit reached: Time limit")).toBeTruthy();
});

it("shows helper details and links to the child session", async () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  render(
    createElement(TraceTimeline, {
      trace: {
        version: 1,
        sessionId: "parent",
        startedAt: stamp,
        end: { reason: "finished" },
        steps: [
          {
            kind: "helper",
            name: "Researcher",
            task: "Find sources",
            status: "ok",
            childSessionId: "child",
            startedAt: stamp,
            endedAt: stamp,
            durationMs: 42,
          },
        ],
      },
    }),
  );
  await userEvent.setup().click(screen.getByText(S.helpers.asked("Researcher")));
  expect(screen.getByText("Find sources")).toBeTruthy();
  expect(screen.getByRole("link", { name: S.helpers.open }).getAttribute("href")).toContain(
    "child",
  );
});

const startedAt = "2026-01-01T00:00:00.000Z";
function liveTrace(): SessionTrace {
  return {
    version: 1,
    sessionId: "s",
    startedAt,
    end: { reason: "unknown" },
    steps: [
      { kind: "model", startedAt },
      {
        kind: "tool",
        name: "Bash",
        input: "sleep 30",
        output: "",
        startedAt: "2026-01-01T00:00:02.000Z",
      },
      { kind: "helper", name: "Researcher", task: "Find sources", status: "running", startedAt },
      {
        kind: "tool",
        name: "Read",
        input: "",
        output: "Done",
        startedAt,
        endedAt: "2026-01-01T00:00:01.000Z",
        durationMs: 1000,
      },
      { kind: "notice", text: "A notice", startedAt },
    ],
  };
}
function summaryValue(label: string) {
  return screen.getByText(label).parentElement!.querySelector("strong")!.textContent;
}
function stepTime(label: string) {
  return screen.getByText(label).closest("summary")!.querySelector("span")!.textContent;
}

function mockTrace(trace: SessionTrace | null = liveTrace()) {
  const read = vi.fn<SessionBridge["trace"]>(async () => ({ ok: true, value: trace }));
  vi.stubGlobal("loom", { sessions: { trace: read } });
  return read;
}
function deferredTrace() {
  let resolve!: (value: Awaited<ReturnType<SessionBridge["trace"]>>) => void;
  const promise = new Promise<Awaited<ReturnType<SessionBridge["trace"]>>>((done) => {
    resolve = done;
  });
  return { promise, resolve: (value: SessionTrace | null) => resolve({ ok: true, value }) };
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mountTrace(running = true) {
  const view = render(createElement(SessionTraceView, { sessionId: "s", running }));
  await act(async () => {});
  return view;
}

it("ticks live durations and polls with one quiet timer, cleared on unmount", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const read = mockTrace();
  const view = await mountTrace();
  expect(summaryValue(S.sessions.trace.status)).toBe("Running");
  expect(screen.queryByText(S.sessions.trace.ended)).toBeNull();
  expect(screen.queryByText(S.sessions.trace.reasons.unknown)).toBeNull();
  expect(summaryValue(S.sessions.trace.duration)).toBe("5s");
  expect(stepTime(S.sessions.trace.model)).toBe("5s");
  expect(stepTime("Tool used: Bash")).toBe("3s");
  expect(stepTime(S.helpers.asked("Researcher"))).toBe("5s");
  expect(stepTime("Tool used: Read")).toBe("1s");
  expect(stepTime("A notice")).toBe("\u2014");
  expect(vi.getTimerCount()).toBe(1);
  await tick(2000);
  expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
  expect(stepTime(S.sessions.trace.model)).toBe("7s");
  expect(stepTime("Tool used: Bash")).toBe("5s");
  expect(stepTime(S.helpers.asked("Researcher"))).toBe("7s");
  expect(stepTime("Tool used: Read")).toBe("1s");
  expect(read).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector('[aria-live], [role="status"], [role="log"]')).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an inactive unknown trace Unknown without ticking its unfinished steps", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const read = mockTrace();
  await mountTrace(false);
  expect(summaryValue(S.sessions.trace.ended)).toBe("Unknown");
  expect(summaryValue(S.sessions.trace.duration)).toBe("1s");
  expect(stepTime(S.sessions.trace.model)).toBe("\u2014");
  await tick(5000);
  expect(summaryValue(S.sessions.trace.duration)).toBe("1s");
  expect(screen.queryByText(S.sessions.trace.status)).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it("adds earlier finished turns to the current run without the idle gap or a jump at the end", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T02:00:05.000Z"));
  const trace: SessionTrace = {
    ...liveTrace(),
    steps: [
      { kind: "model", startedAt, endedAt: "2026-01-01T00:00:40.000Z", durationMs: 40000 },
      { kind: "model", startedAt: "2026-01-01T02:00:00.000Z" },
    ],
  };
  const read = mockTrace(trace);
  const view = await mountTrace();
  expect(summaryValue(S.sessions.trace.duration)).toBe("45s");
  await tick(2000);
  expect(summaryValue(S.sessions.trace.duration)).toBe("47s");
  read.mockResolvedValue({
    ok: true,
    value: {
      ...trace,
      end: { reason: "finished" },
      steps: [
        trace.steps[0],
        { ...trace.steps[1], endedAt: "2026-01-01T02:00:07.000Z", durationMs: 7000 },
      ],
    },
  });
  await act(async () =>
    view.rerender(createElement(SessionTraceView, { sessionId: "s", running: false })),
  );
  expect(summaryValue(S.sessions.trace.duration)).toBe("47s");
});

it("refetches new tool, helper and follow-up steps and stops counting a closed model step", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const read = mockTrace({ ...liveTrace(), steps: [{ kind: "model", startedAt }] });
  await mountTrace();
  read.mockResolvedValue({
    ok: true,
    value: {
      ...liveTrace(),
      steps: [
        { kind: "model", startedAt, endedAt: "2026-01-01T00:00:06.000Z", durationMs: 6000 },
        { kind: "model", startedAt: "2026-01-01T00:00:06.000Z" },
        {
          kind: "tool",
          name: "Read",
          input: "file",
          output: "",
          startedAt: "2026-01-01T00:00:06.000Z",
        },
        {
          kind: "helper",
          name: "Researcher",
          task: "Find sources",
          status: "running",
          startedAt: "2026-01-01T00:00:06.000Z",
        },
      ],
    },
  });
  await tick(1000);
  expect(screen.queryByText("Tool used: Read")).toBeNull();
  await tick(1000);
  const modelTimes = () =>
    screen
      .getAllByText(S.sessions.trace.model)
      .map((label) => label.closest("summary")!.querySelector("span")!.textContent);
  expect(modelTimes()).toEqual(["6s", "1s"]);
  expect(stepTime("Tool used: Read")).toBe("1s");
  expect(stepTime(S.helpers.asked("Researcher"))).toBe("1s");
  await tick(2000);
  expect(modelTimes()).toEqual(["6s", "3s"]);
  expect(summaryValue(S.sessions.trace.duration)).toBe("9s");
});

it("leaves interrupted earlier steps at the placeholder", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-04T04:00:05.000Z"));
  mockTrace({
    ...liveTrace(),
    steps: [
      { kind: "model", startedAt },
      { kind: "tool", name: "Old", input: "", output: "", startedAt },
      { kind: "helper", name: "Old helper", task: "", status: "running", startedAt },
      { kind: "model", startedAt: "2026-01-04T04:00:00.000Z" },
    ],
  });
  await mountTrace();
  await tick(2000);
  expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
  expect(
    screen.getAllByText(S.sessions.trace.model)[0].closest("summary")!.querySelector("span")!
      .textContent,
  ).toBe("\u2014");
  expect(stepTime("Tool used: Old")).toBe("\u2014");
  expect(stepTime(S.helpers.asked("Old helper"))).toBe("\u2014");
});

it("keeps the trace visible while starting and picks up the delayed initial write", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const read = mockTrace();
  const view = await mountTrace(false);
  const pending = deferredTrace();
  read.mockReturnValueOnce(pending.promise);
  view.rerender(createElement(SessionTraceView, { sessionId: "s", running: true }));
  expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
  expect(summaryValue(S.sessions.trace.status)).toBe("Running");
  await act(async () => pending.resolve(liveTrace()));
  expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
  view.unmount();
  read.mockResolvedValueOnce({ ok: true, value: null });
  await mountTrace();
  expect(screen.getByText(S.sessions.trace.empty)).toBeTruthy();
  await tick(2000);
  expect(summaryValue(S.sessions.trace.status)).toBe("Running");
});

it("ignores superseded polls and resets the view when switching sessions", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const read = mockTrace();
  const view = await mountTrace();
  const stale = deferredTrace();
  read.mockReturnValueOnce(stale.promise);
  await tick(2000);
  expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
  const fresh = {
    ...liveTrace(),
    steps: [{ kind: "notice" as const, text: "New snapshot", startedAt }],
  };
  read.mockResolvedValueOnce({ ok: true, value: fresh });
  await tick(2000);
  await act(async () => stale.resolve(liveTrace()));
  expect(screen.getByText("New snapshot")).toBeTruthy();
  const oldSession = deferredTrace(),
    newSession = deferredTrace();
  read.mockReturnValueOnce(oldSession.promise);
  await tick(2000);
  read.mockReturnValueOnce(newSession.promise);
  view.rerender(createElement(SessionTraceView, { sessionId: "other", running: false }));
  expect(screen.getByText(S.sessions.trace.empty)).toBeTruthy();
  expect(screen.queryByText("New snapshot")).toBeNull();
  await act(async () => oldSession.resolve(liveTrace()));
  expect(screen.getByText(S.sessions.trace.empty)).toBeTruthy();
  await act(async () => newSession.resolve({ ...fresh, sessionId: "other" }));
  expect(screen.getByText("New snapshot")).toBeTruthy();
  expect(summaryValue(S.sessions.trace.ended)).toBe("Unknown");
});

function renderChat() {
  const readTrace = mockTrace();
  const listeners = new Set<(event: SessionEvent) => void>();
  const emit = (event: SessionEvent) => listeners.forEach((listener) => listener(event));
  vi.stubGlobal("loom", {
    sessions: {
      trace: readTrace,
      onEvent: (listener: (event: SessionEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  const session: Session = {
    id: "s",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Sleep",
    createdAt: startedAt,
    updatedAt: startedAt,
    messages: [{ id: "user", role: "user", text: "Run sleep 30", createdAt: startedAt }],
  };
  const stop = vi.fn();
  function Chat() {
    const turns = useSessionEvents();
    return createElement(SessionChat, {
      session,
      agentsReady: false,
      sending: false,
      error: false,
      onSend: async () => true,
      onStop: stop,
      turn: turns[session.id],
    });
  }
  render(createElement(Chat));
  return { readTrace, emit, stop };
}
function terminalEvent(reason: "finished" | "error" | "cancelled"): SessionEvent {
  return reason === "error"
    ? { type: "error", sessionId: "s", code: "failed" }
    : {
        type: "done",
        sessionId: "s",
        message:
          reason === "cancelled"
            ? { id: "stopped", role: "notice", text: S.sessions.stopped, createdAt: startedAt }
            : { id: "reply", role: "agent", text: "Done", createdAt: startedAt },
      };
}

it.each(["finished", "error", "cancelled"] as const)(
  "keeps Running frozen until the saved %s trace reloads after the terminal event",
  async (reason) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
    const { readTrace, emit, stop } = renderChat();
    await act(async () => emit({ type: "started", sessionId: "s" }));
    if (reason === "cancelled") {
      fireEvent.click(screen.getByRole("button", { name: S.sessions.stop }));
      expect(stop).toHaveBeenCalledOnce();
    }
    await act(async () =>
      fireEvent.mouseDown(screen.getByRole("tab", { name: S.sessions.trace.label }), {
        button: 0,
        ctrlKey: false,
      }),
    );
    expect(summaryValue(S.sessions.trace.status)).toBe("Running");
    expect(readTrace).toHaveBeenCalledExactlyOnceWith("s");
    await act(async () => {
      emit({ type: "error", sessionId: "s", code: "busy" });
      emit({ type: "error", sessionId: "other", code: "failed" });
    });
    const stalePoll = deferredTrace();
    readTrace.mockReturnValueOnce(stalePoll.promise);
    await tick(2000);
    expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
    const finalRead = deferredTrace();
    readTrace.mockReturnValueOnce(finalRead.promise);
    await act(async () => emit(terminalEvent(reason)));
    expect(readTrace).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
    expect(screen.queryByText("Unknown")).toBeNull();
    expect(summaryValue(S.sessions.trace.status)).toBe("Running");
    await tick(5000);
    expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
    expect(stepTime(S.sessions.trace.model)).toBe("7s");
    await act(async () => stalePoll.resolve(liveTrace()));
    expect(screen.queryByText("Unknown")).toBeNull();
    expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
    await act(async () =>
      finalRead.resolve({
        ...liveTrace(),
        end: reason === "error" ? { reason, message: "Fixture failure" } : { reason },
        steps: [
          { kind: "model", startedAt, endedAt: "2026-01-01T00:00:07.000Z", durationMs: 7000 },
        ],
      }),
    );
    expect(summaryValue(S.sessions.trace.ended)).toBe(
      reason === "error"
        ? "Error: Fixture failure"
        : reason === "cancelled"
          ? "Stopped by you"
          : "Finished",
    );
    expect(screen.queryByText(S.sessions.trace.running)).toBeNull();
    expect(screen.queryByText(S.sessions.trace.empty)).toBeNull();
    await tick(5000);
    expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
    expect(stepTime(S.sessions.trace.model)).toBe("7s");
    expect(readTrace).toHaveBeenCalledTimes(3);
  },
);

it.each(["finished", "error", "cancelled"] as const)(
  "re-enables Export after the %s terminal event",
  async (reason) => {
    const { emit } = renderChat();
    await act(async () => emit({ type: "started", sessionId: "s" }));
    const button = screen.getByRole("button", {
      name: S.sessions.export.label,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await act(async () => emit(terminalEvent(reason)));
    expect(button.disabled).toBe(false);
  },
);
