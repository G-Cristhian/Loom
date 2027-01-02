import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import {
  cacheSessionSummary,
  MAX_SESSION_MESSAGES,
  normalizeMessage,
  sessionSummary,
  type Session,
  type SessionMessage,
} from "../src/sessions/session.js";
import { MAX_TOOL_OUTPUT } from "../src/tools/custom-tool.js";
import { RUN_TIMEOUT_MS, RUN_TIMEOUT_GRACE_MS } from "../src/turn-timeouts.js";
import { forecastUsage } from "../ui/src/usage/usage-forecast.js";
import { summarizePerformance } from "../ui/src/usage/usage-performance.js";
import { summarizeUsage } from "../ui/src/usage/usage-summary.js";

const at = Date.parse("2026-01-20T00:00:00.000Z");
const iso = (offset = 0) => new Date(at + offset).toISOString();
const row: Extract<SessionMessage, { role: "tool" }> = {
  id: "tool-row",
  role: "tool",
  text: "Private tool output",
  createdAt: iso(100),
  tool: {
    name: "read",
    type: "file",
    input: "Input",
    status: "ok",
    detail: "File read",
    durationMs: 100,
  },
};
const message = (role: "user" | "agent", offset: number, text = role): SessionMessage => ({
  id: `${role}-${offset}`,
  role,
  text,
  createdAt: iso(offset),
});
const session = (messages: SessionMessage[]): Session => ({
  id: "session",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  title: "Question",
  createdAt: iso(-14 * 86400000),
  updatedAt: iso(500),
  messages,
  usage: { tokensIn: 30, tokensOut: 20, model: "fixture", estimatedCost: 1 },
});

it.each(["ok", "failed", "timeout", "refused"] as const)(
  "round-trips a tool message with %s status, including empty output",
  (status) => {
    for (const text of ["", " \n", "x".repeat(MAX_TOOL_OUTPUT), "😀".repeat(MAX_TOOL_OUTPUT / 4)]) {
      const value = { ...row, text, tool: { ...row.tool, status } };
      expect(normalizeMessage(value)).toEqual(value);
    }
    const value = { ...row, tool: { name: "unknown", type: "http", status, durationMs: 0 } };
    expect(normalizeMessage(value)).toEqual(value);
  },
);
it.each([
  { ...row, text: null },
  { ...row, text: "x".repeat(MAX_TOOL_OUTPUT + 1) },
  { ...row, text: "😀".repeat(MAX_TOOL_OUTPUT / 4 + 1) },
  { ...row, failed: true },
  { ...row, tool: null },
  { ...row, id: "../bad" },
  { ...row, createdAt: "bad" },
  ...[
    { name: 1 },
    { name: "x".repeat(200001) },
    { type: "other" },
    { status: "other" },
    { input: 1 },
    { input: "x".repeat(20001) },
    { detail: 1 },
    { detail: "x".repeat(1001) },
    { durationMs: -1 },
    { durationMs: NaN },
    { durationMs: Infinity },
    { durationMs: "1" },
    { durationMs: undefined },
  ].map((tool) => ({ ...row, tool: { ...row.tool, ...tool } })),
])("rejects malformed tool message %# consistently with other message roles", (input) => {
  expect(() => normalizeMessage(input)).toThrow("invalid");
});
it("counts a chain once, using its final answer for duration and failure", () => {
  const messages = [
    message("user", 0),
    message("agent", 10),
    row,
    message("agent", 200),
    { ...row, id: "second-tool", createdAt: iso(300) },
    message("agent", 500),
  ];
  expect(sessionSummary(session(messages), at + 1000).runs).toEqual([
    { started: iso(), durationMs: 500, failed: false },
  ]);
  messages[messages.length - 1] = { ...message("agent", 500), role: "agent", failed: true };
  expect(sessionSummary(session(messages), at + 1000).runs).toEqual([
    { started: iso(), durationMs: 500, failed: true },
  ]);
});
it("keeps a chain unanswered after a tool row until a follow-up answers, without counting the row as a run", () => {
  const value = session([message("user", 0), message("agent", 10), row]);
  expect(cacheSessionSummary(value).unansweredRunStarted).toBe(iso());
  expect(sessionSummary(value, at + 1000).runs).toEqual([]);
  expect(sessionSummary(value, at + 100 + RUN_TIMEOUT_MS + RUN_TIMEOUT_GRACE_MS).runs).toEqual([
    { started: iso(), failed: true },
  ]);
  expect(
    sessionSummary(
      session([...value.messages, message("user", 300), message("agent", 500)]),
      at + 1000,
    ).runs,
  ).toEqual([
    { started: iso(), failed: true },
    { started: iso(300), durationMs: 200, failed: false },
  ]);
  expect(sessionSummary(session([row]), at + 1000).runs).toEqual([]);
});
it("leaves usage and forecast totals unchanged and counts only one performance run for a chain", () => {
  const simple = sessionSummary(session([message("user", 0), message("agent", 500)]), at + 1000);
  const chain = sessionSummary(
    session([message("user", 0), message("agent", 10), row, message("agent", 500)]),
    at + 1000,
  );
  const agents = [{ id: "ada", identity: { name: "Ada" } }];
  const usage = summarizeUsage([chain], "all", at + 1000, agents, []);
  expect(usage).toEqual(summarizeUsage([simple], "all", at + 1000, agents, []));
  expect(forecastUsage([chain], at + 1000, agents)).toEqual(
    forecastUsage([simple], at + 1000, agents),
  );
  expect(summarizePerformance([chain], "all", at + 1000, agents, usage.byAgent)).toEqual([
    { id: "ada", name: "Ada", runs: 1, averageDurationMs: 500, failureRate: 0, totalTokens: 50 },
  ]);
});

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-tool-sessions-"));
});
afterEach(async () => {
  await fs.rm(root, { force: true, recursive: true });
});
it("persists tool rows, ignores them in search and title, and loads unchanged old files", async () => {
  const store = new SessionFileStore(root);
  await store.initialize();
  const old = await store.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Question",
  });
  expect(await new SessionFileStore(root).get(old.id)).toEqual(old);
  await store.appendMessage(old.id, row);
  expect((await new SessionFileStore(root).get(old.id)).messages).toEqual([...old.messages, row]);
  expect((await store.list())[0]).toMatchObject({ title: "Question", preview: "Question" });
  expect(await store.search("Private tool output")).toEqual({ results: [], more: false });
  expect(await store.search("Input")).toEqual({ results: [], more: false });
  expect((await store.search("Question")).results).toHaveLength(1);
  const file = join(root, "sessions", old.id, "session.json");
  const malformed = {
    ...old,
    messages: [...old.messages, { ...row, tool: { ...row.tool, status: "bad" } }],
  };
  await fs.writeFile(file, JSON.stringify(malformed));
  await expect(new SessionFileStore(root).get(old.id)).rejects.toMatchObject({ code: "invalid" });
  expect(await new SessionFileStore(root).list()).toEqual([]);
});
it("counts every tool row toward the existing session message cap", async () => {
  const store = new SessionFileStore(root);
  await store.initialize();
  const saved = await store.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Question",
  });
  saved.messages = Array.from({ length: MAX_SESSION_MESSAGES - 1 }, (_, i) => ({
    ...row,
    id: `tool-${i}`,
  }));
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(saved));
  expect((await store.appendMessage(saved.id, row)).messages).toHaveLength(MAX_SESSION_MESSAGES);
  await expect(store.appendMessage(saved.id, { ...row, id: "overflow" })).rejects.toMatchObject({
    code: "invalid",
  });
});
