import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentFileStore } from "../src/agent-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { importAgents } from "../src/agent-transfer-import.js";
import { buildExport, parseImport } from "../src/agents/agent-transfer.js";
import {
  evaluateCheck,
  parseJudgeReply,
  validTestCases,
  type AgentTestCase,
} from "../src/agent-tests/agent-tests.js";
import { createAgentTestRunner } from "../src/agent-tests/runner.js";
import { sessionInput } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { draft, fakeKeychain } from "./agent-fixtures.js";

type Send = Parameters<typeof createAgentTestRunner>[0]["runner"]["send"];
const testCase: AgentTestCase = {
  id: "case-one",
  name: "Greeting",
  prompt: "Say hello",
  checks: [{ kind: "contains", value: "HELLO", ignoreCase: true }],
};
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-agent-tests-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
it("evaluates text and safe patterns and rejects unsafe patterns", () => {
  expect(evaluateCheck(testCase.checks[0], "Hello there").passed).toBe(true);
  expect(evaluateCheck({ kind: "contains", value: "HELLO" }, "Hello").passed).toBe(false);
  expect(evaluateCheck({ kind: "notContains", value: "bye", ignoreCase: true }, "BYE").passed).toBe(
    false,
  );
  expect(evaluateCheck({ kind: "notContains", value: "bye" }, "hello").passed).toBe(true);
  expect(evaluateCheck({ kind: "regex", value: "hello" }, "HELLO").passed).toBe(false);
  expect(evaluateCheck({ kind: "regex", value: "hello", ignoreCase: true }, "HELLO").passed).toBe(
    true,
  );
  expect(evaluateCheck({ kind: "regex", value: "[0-9]+" }, "order 123").passed).toBe(true);
  expect(evaluateCheck({ kind: "regex", value: "a+" }, "b".repeat(9000)).reason).toBe(
    S.agentTests.regexIncomplete,
  );
  expect(validTestCases([{ ...testCase, checks: [{ kind: "regex", value: "(a+)+" }] }])).toBe(
    false,
  );
});
it("requires a clear judge verdict", () => {
  expect(parseJudgeReply('{"pass":true,"reason":"Good answer"}')).toEqual({
    passed: true,
    reason: "Good answer",
  });
  expect(parseJudgeReply('{"pass":false,"reason":"Missing detail"}')).toEqual({
    passed: false,
    reason: "Missing detail",
  });
  for (const value of ["yes", "{}", '{"pass":"true","reason":"fine"}', '{"pass":true,"reason":""}'])
    expect(parseJudgeReply(value)).toEqual({ passed: false, reason: S.agentTests.invalidJudge });
});
it("stores cases separately, retains fifty runs, transfers cases and hides sessions", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  expect(await agents.readTests(agent.id)).toEqual([]);
  await agents.saveTests(agent.id, [testCase]);
  for (let i = 0; i < 52; i++)
    await agents.saveTestRun(agent.id, {
      id: `${i}`,
      startedAt: new Date().toISOString(),
      results: [],
    });
  expect((await agents.readTestRuns(agent.id)).map((run) => run.id)).toEqual(
    Array.from({ length: 50 }, (_, i) => `${51 - i}`),
  );
  const file = buildExport(
    [agent],
    [],
    [],
    new Date().toISOString(),
    new Map([[agent.id, await agents.readTests(agent.id)]]),
  ).file;
  expect(parseImport(JSON.stringify(file), root)).toEqual({ ok: true, plan: file });
  const imported = await importAgents(
    JSON.stringify(file),
    { a1: "rename" },
    {
      root,
      agents,
      schedules: { list: async () => [], importDisabled: vi.fn() },
      workflows: { list: async () => [], create: vi.fn() },
    },
  );
  expect(imported.errors).toEqual([]);
  const copied = (await agents.list()).find((item) => item.id !== agent.id)!;
  expect(await agents.readTests(copied.id)).toEqual([testCase]);
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const hidden = await sessions.create({
    agentId: agent.id,
    agentName: "Agent",
    agentBackend: "claude",
    text: "Secret test",
    hidden: true,
  });
  await sessions.create({
    agentId: agent.id,
    agentName: "Agent",
    agentBackend: "claude",
    text: "Visible",
  });
  expect(await sessions.list()).toHaveLength(1);
  expect((await sessions.search("Secret test")).results).toHaveLength(0);
  expect((await sessions.get(hidden.id)).hidden).toBe(true);
  const restarted = new SessionFileStore(root);
  expect(await restarted.list()).toHaveLength(1);
});
it("runs sequential cases with judge usage and writes a judge trace step", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await agents.saveTests(agent.id, [
    { ...testCase, checks: [...testCase.checks, { kind: "judge", value: "Be friendly" }] },
    { ...testCase, id: "two", name: "Other" },
  ]);
  let count = 0;
  const send = vi.fn<Send>(async (_id, input, emit, call) => {
    const session = await sessions.create({
      agentId: agent.id,
      agentName: "Agent",
      agentBackend: "claude",
      text: sessionInput(input).text,
      ...(call?.hidden && { hidden: true }),
    });
    await sessions.recordUsage(session.id, { model: "model", tokensIn: 3, tokensOut: 2 });
    await sessions.writeTrace(session.id, {
      version: 1,
      sessionId: session.id,
      startedAt: new Date().toISOString(),
      end: { reason: "finished" },
      steps: [],
    });
    const text = ++count === 2 ? '{"pass":true,"reason":"Friendly"}' : "Hello there";
    emit({
      sessionId: session.id,
      type: "done",
      message: { id: "msg", role: "agent", text, createdAt: new Date().toISOString() },
    });
    return { sessionId: session.id };
  });
  const service = createAgentTestRunner({ agents, sessions, runner: { send } });
  const run = await service.start(agent.id);
  expect(run.results.map((r) => r.status)).toEqual(["passed", "passed"]);
  expect(run.results[0]).toMatchObject({ tokensIn: 6, tokensOut: 4 });
  expect((await sessions.trace(run.results[0].sessionId!))?.steps).toContainEqual(
    expect.objectContaining({ kind: "judge", passed: true, reason: "Friendly" }),
  );
  expect(send).toHaveBeenCalledTimes(3);
  expect(await sessions.list()).toEqual([]);
  expect(send.mock.calls[1][3]).toMatchObject({ grading: true, tools: false });
  expect(await fs.readdir(join(root, "sessions"))).toHaveLength(2);
});
it.each(["hold", "flag"] as const)("reports a guardrail %s clearly", async (action) => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await agents.saveTests(agent.id, [testCase]);
  const send = vi.fn<Send>(async (_id, input, emit) => {
    const session = await sessions.create({
      agentId: agent.id,
      agentName: "Agent",
      agentBackend: "claude",
      text: sessionInput(input).text,
      hidden: true,
    });
    emit({
      sessionId: session.id,
      type: "done",
      message: {
        id: "msg",
        role: "agent",
        text: "Hello",
        createdAt: new Date().toISOString(),
        guardrail: { held: action === "hold", rules: ["Private"] },
      },
    });
    return { sessionId: session.id };
  });
  const service = createAgentTestRunner({ agents, sessions, runner: { send } });
  const run = await service.start(agent.id);
  expect(run.results[0].status).toBe(action === "hold" ? "failed" : "flagged");
  expect(run.results[0].error).toContain("Private");
  if (action === "hold") expect(run.results[0].held).toBe(true);
  else expect(run.results[0].checks[0].passed).toBe(true);
});
it.each([true, false])(
  "labels blocked-only answers and keeps the check verdict: passed=%s",
  async (passed) => {
    const agents = new AgentFileStore(root, fakeKeychain());
    await agents.initialize();
    const agent = await agents.save(draft());
    const sessions = new SessionFileStore(root);
    await sessions.initialize();
    await agents.saveTests(agent.id, [testCase]);
    const send = vi.fn<Send>(async (_id, input, emit) => {
      const session = await sessions.create({
        agentId: agent.id,
        agentName: "Agent",
        agentBackend: "claude",
        text: sessionInput(input).text,
        hidden: true,
      });
      emit({
        sessionId: session.id,
        type: "done",
        message: {
          id: "msg",
          role: "agent",
          text: passed ? "Hello" : "Goodbye",
          createdAt: new Date().toISOString(),
          guardrail: { held: false, rules: [], blocked: ["Private"] },
        },
      });
      return { sessionId: session.id };
    });
    const run = await createAgentTestRunner({ agents, sessions, runner: { send } }).start(agent.id);
    expect(run.results[0]).toMatchObject({
      status: passed ? "passed" : "failed",
      error: S.guardrails.blocked("Private"),
      checks: [{ passed }],
    });
    expect(run.results[0].held).toBeUndefined();
    expect((await agents.readTestRuns(agent.id))[0].results[0]).toEqual(run.results[0]);
  },
);
it("records provider errors and cancels the current case before skipping the rest", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await agents.saveTests(agent.id, [testCase, { ...testCase, id: "two" }]);
  const failure = createAgentTestRunner({
    agents,
    sessions,
    runner: { send: vi.fn(async () => ({ error: "unsupported" as const })) },
  });
  expect((await failure.start(agent.id, [testCase.id])).results[0]).toMatchObject({
    status: "failed",
    error: S.sessions.errors.unsupported,
  });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const send = vi.fn<Send>(async (_id, input, emit, call) => {
    const session = await sessions.create({
      agentId: agent.id,
      agentName: "Agent",
      agentBackend: "claude",
      text: sessionInput(input).text,
      hidden: true,
    });
    call!.signal!.addEventListener(
      "abort",
      () => emit({ sessionId: session.id, type: "error", code: "failed" }),
      { once: true },
    );
    started();
    return { sessionId: session.id };
  });
  const service = createAgentTestRunner({ agents, sessions, runner: { send } });
  const pending = service.start(agent.id);
  await ready;
  service.cancel(agent.id);
  const run = await pending;
  expect(run.results.map((r) => r.status)).toEqual(["failed", "skipped"]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await agents.readTestRuns(agent.id)).toHaveLength(2);
});

it("keeps a guardrail note when a check fails", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await agents.saveTests(agent.id, [
    { ...testCase, checks: [{ kind: "contains", value: "missing" }] },
  ]);
  const send = vi.fn<Send>(async (_id, input, emit) => {
    const session = await sessions.create({
      agentId: agent.id,
      agentName: "Agent",
      agentBackend: "claude",
      text: sessionInput(input).text,
      hidden: true,
    });
    emit({
      sessionId: session.id,
      type: "done",
      message: {
        id: "msg",
        role: "agent",
        text: "Hello",
        createdAt: new Date().toISOString(),
        guardrail: { held: false, rules: ["Private"] },
      },
    });
    return { sessionId: session.id };
  });
  const result = (
    await createAgentTestRunner({ agents, sessions, runner: { send } }).start(agent.id)
  ).results[0];
  expect(result.status).toBe("failed");
  expect(result.error).toContain("Private");
});
it("deletes hidden case sessions when their run is evicted", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  await agents.saveTests(agent.id, [testCase]);
  const old = await sessions.create({
    agentId: agent.id,
    agentName: "Agent",
    agentBackend: "claude",
    text: "Old",
    hidden: true,
  });
  await agents.saveTestRun(agent.id, {
    id: "old",
    startedAt: new Date().toISOString(),
    results: [
      {
        caseId: "old",
        name: "Old",
        status: "failed",
        checks: [],
        answer: "",
        durationMs: 0,
        sessionId: old.id,
      },
    ],
  });
  for (let i = 0; i < 49; i++)
    await agents.saveTestRun(agent.id, {
      id: String(i),
      startedAt: new Date().toISOString(),
      results: [],
    });
  const send = vi.fn<Send>(async (_id, input, emit) => {
    const session = await sessions.create({
      agentId: agent.id,
      agentName: "Agent",
      agentBackend: "claude",
      text: sessionInput(input).text,
      hidden: true,
    });
    emit({
      sessionId: session.id,
      type: "done",
      message: { id: "msg", role: "agent", text: "Hello", createdAt: new Date().toISOString() },
    });
    return { sessionId: session.id };
  });
  await createAgentTestRunner({ agents, sessions, runner: { send } }).start(agent.id);
  await expect(sessions.get(old.id)).rejects.toThrow();
});

it("rejects malformed run entries and oversized test files", async () => {
  const agents = new AgentFileStore(root, fakeKeychain());
  await agents.initialize();
  const agent = await agents.save(draft());
  const folder = join(root, "agents", agent.id);
  await fs.writeFile(
    join(folder, "test-runs.json"),
    JSON.stringify([{ id: "run", startedAt: "today", results: [{ caseId: "case" }] }]),
  );
  await expect(agents.readTestRuns(agent.id)).rejects.toThrow();
  await expect(
    agents.saveTestRun(agent.id, { id: "new", startedAt: new Date().toISOString(), results: [] }),
  ).rejects.toThrow();
  await fs.writeFile(join(folder, "tests.json"), Buffer.alloc(25 * 1024 * 1024 + 1));
  await expect(agents.readTests(agent.id)).rejects.toThrow();
});
