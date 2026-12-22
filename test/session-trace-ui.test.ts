// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { TraceTimeline } from "../ui/src/sessions/session-trace-view";
import type { SessionTrace } from "../src/sessions/session-trace.js";
import { S } from "../src/strings.js";
afterEach(cleanup);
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
