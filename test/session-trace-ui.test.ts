// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { TraceTimeline } from "../ui/src/sessions/session-trace-view";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { useSessionEvents } from "../ui/src/sessions/use-session-events";
import type { SessionTrace } from "../src/sessions/session-trace.js";
import type { Session, SessionEvent } from "../src/sessions/session.js";
import type { SessionBridge } from "../src/sessions/bridge.js";
import { S } from "../src/strings.js";
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("shows an empty state for older sessions", () => {
  render(createElement(TraceTimeline, { trace: null }));
  expect(screen.getByText(S.sessions.trace.empty)).toBeTruthy();
});
it("shows a timeline and expands a tool's input and output", async () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  const trace: SessionTrace = { version: 1, sessionId: "s", startedAt: stamp, end: { reason: "finished" }, steps: [
    { kind: "model", startedAt: stamp, endedAt: stamp, durationMs: 100, tokensIn: 10, tokensOut: 5 },
    { kind: "tool", name: "Search", input: "test query", output: "result text", startedAt: stamp, endedAt: stamp, durationMs: 42 },
  ] };
  const user = userEvent.setup(); render(createElement(TraceTimeline, { trace }));
  expect(screen.getByText("15 tokens")).toBeTruthy();
  const row = screen.getByText("Tool used: Search").closest("details")!;
  expect(row.open).toBe(false); await user.click(screen.getByText("Tool used: Search")); expect(row.open).toBe(true);
  expect(screen.getByText("test query")).toBeTruthy(); expect(screen.getByText("result text")).toBeTruthy();
});

it("explains truncated traces and displays the end reason", () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  render(createElement(TraceTimeline, { trace: { version: 1, sessionId: "s", startedAt: stamp, end: { reason: "limit", limit: "Time limit" }, truncated: true, steps: [] } }));
  expect(screen.getByText("Later steps were not recorded because this session is very long.")).toBeTruthy();
  expect(screen.getByText("Limit reached: Time limit")).toBeTruthy();
});

it("shows helper details and links to the child session", async () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  render(createElement(TraceTimeline, { trace: { version: 1, sessionId: "parent", startedAt: stamp, end: { reason: "finished" }, steps: [
    { kind: "helper", name: "Researcher", task: "Find sources", status: "ok", childSessionId: "child", startedAt: stamp, endedAt: stamp, durationMs: 42 },
  ] } }));
  await userEvent.setup().click(screen.getByText(S.helpers.asked("Researcher")));
  expect(screen.getByText("Find sources")).toBeTruthy();
  expect(screen.getByRole("link", { name: S.helpers.open }).getAttribute("href")).toContain("child");
});

const startedAt = "2026-01-01T00:00:00.000Z";
function liveTrace(): SessionTrace {
  return { version: 1, sessionId: "s", startedAt, end: { reason: "unknown" }, steps: [
    { kind: "model", startedAt },
    { kind: "tool", name: "Bash", input: "sleep 30", output: "", startedAt: "2026-01-01T00:00:02.000Z" },
    { kind: "helper", name: "Researcher", task: "Find sources", status: "running", startedAt },
    { kind: "tool", name: "Read", input: "", output: "Done", startedAt, endedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000 },
    { kind: "notice", text: "A notice", startedAt },
  ] };
}
function summaryValue(label: string) { return screen.getByText(label).parentElement!.querySelector("strong")!.textContent; }
function stepTime(label: string) { return screen.getByText(label).closest("summary")!.querySelector("span")!.textContent; }

it("shows Running and ticks live run and step durations with one quiet timer, cleared on unmount", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  const view = render(createElement(TraceTimeline, { trace: liveTrace(), running: true }));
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
  act(() => vi.advanceTimersByTime(2000));
  expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
  expect(stepTime(S.sessions.trace.model)).toBe("7s");
  expect(stepTime("Tool used: Bash")).toBe("5s");
  expect(stepTime(S.helpers.asked("Researcher"))).toBe("7s");
  expect(stepTime("Tool used: Read")).toBe("1s");
  expect(view.container.querySelector('[aria-live], [role="status"], [role="log"]')).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps an inactive unknown trace Unknown without ticking its unfinished steps", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  render(createElement(TraceTimeline, { trace: liveTrace(), running: false }));
  expect(summaryValue(S.sessions.trace.ended)).toBe("Unknown");
  expect(summaryValue(S.sessions.trace.duration)).toBe("1s");
  expect(stepTime(S.sessions.trace.model)).toBe("\u2014");
  expect(vi.getTimerCount()).toBe(0);
  act(() => vi.advanceTimersByTime(5000));
  expect(summaryValue(S.sessions.trace.duration)).toBe("1s");
  expect(screen.queryByText(S.sessions.trace.status)).toBeNull();
});

it.each(["finished", "error", "cancelled"] as const)("reloads the saved %s trace after the chat's terminal event and stops ticking", async (reason) => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:05.000Z"));
  let stored = liveTrace();
  const readTrace = vi.fn<SessionBridge["trace"]>(async () => ({ ok: true, value: stored }));
  const listeners = new Set<(event: SessionEvent) => void>();
  const emit = (event: SessionEvent) => listeners.forEach((listener) => listener(event));
  vi.stubGlobal("loom", { sessions: {
    trace: readTrace,
    onEvent: (listener: (event: SessionEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
  } });
  const session: Session = { id: "s", agentId: "ada", agentName: "Ada", agentBackend: "claude", title: "Sleep",
    createdAt: startedAt, updatedAt: startedAt, messages: [{ id: "user", role: "user", text: "Run sleep 30", createdAt: startedAt }] };
  const stop = vi.fn();
  function Chat() {
    const turns = useSessionEvents();
    return createElement(SessionChat, { session, agentsReady: false, sending: false, error: false,
      onSend: async () => true, onStop: stop, turn: turns[session.id] });
  }
  const intervals = vi.spyOn(globalThis, "setInterval");
  const clear = vi.spyOn(globalThis, "clearInterval");
  render(createElement(Chat));
  await act(async () => emit({ type: "started", sessionId: session.id }));
  const stopButton = screen.getByRole("button", { name: S.sessions.stop });
  if (reason === "cancelled") {
    fireEvent.click(stopButton);
    expect(stop).toHaveBeenCalledOnce();
  }
  const exportButton = screen.getByRole("button", { name: S.sessions.export.label }) as HTMLButtonElement;
  expect(exportButton.disabled).toBe(true);
  await act(async () => fireEvent.mouseDown(screen.getByRole("tab", { name: S.sessions.trace.label }), { button: 0, ctrlKey: false }));
  expect(summaryValue(S.sessions.trace.status)).toBe("Running");
  expect(readTrace).toHaveBeenCalledExactlyOnceWith(session.id);
  const clockIndex = intervals.mock.calls.findIndex((call) => call[1] === 1000);
  expect(clockIndex).toBeGreaterThanOrEqual(0);
  const clock = intervals.mock.results[clockIndex].value;
  // Busy and other sessions' terminal events must not end this trace.
  await act(async () => {
    emit({ type: "error", sessionId: session.id, code: "busy" });
    emit({ type: "error", sessionId: "other", code: "failed" });
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
  expect(readTrace).toHaveBeenCalledTimes(1);
  stored = { ...stored, end: reason === "error" ? { reason, message: "Fixture failure" } : { reason },
    steps: [{ kind: "model", startedAt, endedAt: "2026-01-01T00:00:07.000Z", durationMs: 7000 }] };
  await act(async () => emit(reason === "error" ? { type: "error", sessionId: session.id, code: "failed" }
    : { type: "done", sessionId: session.id, message: reason === "cancelled"
      ? { id: "stopped", role: "notice", text: S.sessions.stopped, createdAt: startedAt }
      : { id: "reply", role: "agent", text: "Done", createdAt: startedAt } }));
  expect(readTrace).toHaveBeenCalledTimes(2);
  expect(summaryValue(S.sessions.trace.ended)).toBe(reason === "error" ? "Error: Fixture failure" : reason === "cancelled" ? "Stopped by you" : "Finished");
  expect(screen.queryByText(S.sessions.trace.running)).toBeNull();
  expect(clear).toHaveBeenCalledWith(clock);
  expect(exportButton.disabled).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(summaryValue(S.sessions.trace.duration)).toBe("7s");
  expect(within(screen.getByText(S.sessions.trace.model).closest("summary")!).getByText("7s")).toBeTruthy();
  expect(vi.getTimerCount()).toBe(0);
});
