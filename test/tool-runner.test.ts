import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { workflowInput, workflowStep, workflowDate } from "./workflow-fixtures.js";
import { createSessionRunner } from "../src/session-runner.js";
import { SessionFileStore } from "../src/session-files.js";
import { MAX_SESSION_MESSAGES, type SessionEvent } from "../src/sessions/session.js";
import { toolsPrompt } from "../src/tools/tool-protocol.js";
import { MAX_TOOL_CALLS } from "../src/tools/custom-tool.js";
import type { executeTool } from "../src/tools/tool-executor.js";
import { knowledgeBlock } from "../src/agents/knowledge-prompt.js";
import { promptLimit, promptSize } from "../src/agents/agent-memory.js";
import { agentPrompt } from "../src/agents/agent-prompt.js";
import { projectContext } from "../src/projects/context.js";
import { developerInstructions } from "../src/sessions/codex-session.js";
import type { KnowledgeMatch } from "../src/knowledge-search.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-tool-runner-"));
});
afterEach(async () => {
  runners.splice(0).forEach((runner) => runner.stopAll());
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { force: true, recursive: true });
});
const block = (tool = "read", input?: string) =>
  "```loom-tool\n" + JSON.stringify({ tool, input }) + "\n```";
async function fixture(backend: "claude" | "codex" | "gemini" = "claude", timeoutMs?: number) {
  const agent = savedAgent({ backend: { id: backend, model: "fixture-model" } });
  agent.tools.custom = [
    {
      id: "read",
      name: "read",
      description: "Read fixture",
      type: "file",
      path: join(root, "fixture.txt"),
    },
  ];
  agent.memory.enabled = true;
  const agents = {
    list: vi.fn(async () => [agent]),
    readMemory: vi.fn(async () => ({ text: "Remembered fact", overLimit: false })),
    claimCodexModelNotice: async () => false,
    appendMemory: vi.fn(async () => "added" as const),
  };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const spawned = sessionSpawnFixture();
  const resolve = async () => ({ command: "/fake/fixture-cli", env: {} });
  const execute = vi.fn<typeof executeTool>(async (tool) => ({
    status: tool ? "ok" : "refused",
    detail: tool ? "File read" : "Unknown tool",
    output: tool ? "Fixture result" : "",
    durationMs: 12,
  }));
  const project = {
    id: "project",
    name: "Fixture project",
    type: "code" as const,
    localPath: root,
    additionalContext: "",
    agents: [agent.id],
    contextFiles: [],
    createdAt: agent.createdAt,
  };
  const knowledge = {
    search: vi.fn<() => Promise<KnowledgeMatch[]>>(async () => []),
    check: vi.fn(),
  };
  const runner = createSessionRunner({
    agents,
    projects: { list: async () => [project] },
    sessions,
    workspace: root,
    spawn: spawned.start,
    kill: vi.fn<typeof process.kill>(() => true),
    claudeCli: {
      status: async () => ({ installed: true, signedIn: true, tokenSaved: false }),
      resolve,
    },
    codexCli: {
      status: async () => ({ installed: true, signedIn: true }),
      models: async () => ({
        models: [{ id: "gpt-6-astra", label: "Astra" }],
        defaultModel: "gpt-6-astra",
      }),
      resolve,
    },
    geminiCli: { status: async () => ({ installed: true, ready: true }), resolve },
    executeTool: execute,
    timeoutMs,
    knowledge,
    platform: "linux",
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const send = async (id: string | null = null, tools = true) => {
    const result = await runner.send(
      id,
      { agentId: agent.id, projectId: project.id, text: "User question" },
      (event) => events.push(event),
      { tools },
    );
    if (!("sessionId" in result)) throw new Error("Unsupported fixture");
    return result.sessionId;
  };
  const waitSpawn = (count = 1) =>
    vi.waitFor(() => expect(spawned.start).toHaveBeenCalledTimes(count));
  const done = (count = 1) =>
    vi.waitFor(() =>
      expect(
        events.filter((event) => event.type === "done" || event.type === "error"),
      ).toHaveLength(count),
    );
  function finish(text: string, failed = false, index = spawned.children.length - 1) {
    const usage = { input_tokens: 12, output_tokens: 7 };
    if (backend === "claude")
      spawned.line(
        {
          type: "result",
          subtype: failed ? "error" : "success",
          result: text,
          session_id: "same-thread",
          usage,
        },
        index,
      );
    if (backend === "codex") {
      spawned.line({ type: "thread.started", thread_id: "same-thread" }, index);
      spawned.line({ type: "item.completed", item: { type: "agent_message", text } }, index);
      spawned.line({ type: failed ? "turn.failed" : "turn.completed", usage }, index);
    }
    if (backend === "gemini") {
      spawned.line({ type: "init", session_id: "same-thread" }, index);
      spawned.line({ type: "message", role: "assistant", content: text }, index);
      spawned.line({ type: "result", status: failed ? "error" : "success", stats: usage }, index);
    }
  }
  function input(index: number): string {
    const text = (spawned.children[index].stdin as PassThrough).read()?.toString();
    return backend === "claude" ? JSON.parse(text).message.content : text;
  }
  return {
    ...spawned,
    runner,
    agent,
    agents,
    project,
    sessions,
    execute,
    knowledge,
    events,
    send,
    waitSpawn,
    done,
    finish,
    input,
  };
}

it.each(["claude", "codex", "gemini"] as const)(
  "%s stores ordered messages live, resumes with results and records each turn's usage",
  async (backend) => {
    const f = await fixture(backend);
    const id = await f.send();
    await f.waitSpawn();
    const prompt = toolsPrompt(f.agent.tools.custom, true);
    if (backend === "gemini") expect(f.input(0)).toContain(prompt);
    else
      expect(f.start.mock.calls[0][1].join(" ")).toContain(
        backend === "codex" ? "loom-tool" : prompt,
      );
    f.finish("Reading now\n" + block("read", "input text") + "\n" + block());
    await f.waitSpawn(2);
    expect(f.runner.busy()).toBe(true);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.execute.mock.calls[0]).toEqual([
      f.agent.tools.custom[0],
      "input text",
      expect.any(AbortSignal),
      { projectPath: root },
    ]);
    const rows = (await f.sessions.get(id)).messages;
    expect(rows.map(({ role }) => role)).toEqual(["user", "agent", "tool", "tool"]);
    expect(rows[1].text).toBe("Reading now");
    expect(
      f.events.filter((event) => event.type === "message").map((event) => event.message),
    ).toEqual(rows.slice(1));
    expect(f.events.filter((event) => event.type === "done" || event.type === "error")).toEqual([]);
    expect(f.start.mock.calls[1][1]).toContain("same-thread");
    const results = f.input(1);
    expect(results).toContain(S.tools.custom.results.heading);
    expect(results).toContain("Fixture result");
    if (backend === "gemini") expect(results).not.toContain("<agent_instructions>");
    if (backend === "claude") {
      expect(f.start.mock.calls[1][1]).toEqual(
        expect.arrayContaining([
          "--restricted",
          "--safe-mode",
          "--strict-mcp-config",
          "--tools",
          "Read,Glob,Grep,Write,Edit",
        ]),
      );
    } else if (backend === "codex")
      expect(f.start.mock.calls[1][1]).toContain('sandbox_mode="workspace-write"');
    else
      expect(f.start.mock.calls[1][1]).toEqual(
        expect.arrayContaining(["--approval-mode", "plan", "--extensions", "none"]),
      );
    f.finish("Final answer");
    await f.done();
    const saved = await f.sessions.get(id);
    expect(saved.messages.map(({ role }) => role)).toEqual([
      "user",
      "agent",
      "tool",
      "tool",
      "agent",
    ]);
    expect(saved.usage).toMatchObject({ tokensIn: 24, tokensOut: 14 });
    const trace = await f.sessions.trace(id);
    expect(trace?.steps.filter((step) => step.kind === "tool")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "read",
          input: "input text",
          output: "Fixture result",
          durationMs: expect.any(Number),
        }),
      ]),
    );
    expect(trace?.steps.filter((step) => step.kind === "model")).toHaveLength(2);
    expect((await f.sessions.list())[0].runs).toHaveLength(1);
    expect(f.runner.busy()).toBe(false);
  },
);
for (const backend of ["claude", "codex"] as const) {
  it.each([false, true])(
    `${backend} retains chain knowledge with one search and notice, re-fit=%s`,
    async (refit) => {
      const f = await fixture(backend);
      f.agent.knowledgeBase = { folder: join(root, "docs") };
      const matches = [
        { file: "high.txt", text: "Highest scoring chunk", score: 1 },
        { file: "low.txt", text: "Lower scoring chunk", score: 0.5 },
      ];
      f.knowledge.search.mockResolvedValue(matches);
      const argument = backend === "codex" ? developerInstructions : (value: string) => value;
      const id = await f.send();
      await f.waitSpawn();
      expect(f.input(0)).toContain("Highest scoring chunk");
      if (refit) {
        const base =
          agentPrompt(f.agent) +
          "\n\n" +
          projectContext(f.project) +
          toolsPrompt(f.agent.tools.custom, true);
        f.agent.harness.does += "h".repeat(
          promptLimit("linux") -
            promptSize(knowledgeBlock(matches.slice(0, 1)) + base, "linux", argument),
        );
      }
      f.finish(block());
      await f.waitSpawn(2);
      const args = f.start.mock.calls[1][1];
      const prompt =
        backend === "claude"
          ? args[args.indexOf("--system-prompt") + 1]
          : JSON.parse(
              args
                .find((arg) => arg.startsWith("developer_instructions="))!
                .slice("developer_instructions=".length),
            );
      expect(prompt).not.toContain("<knowledge>");
      const followup = f.input(1);
      expect(followup).toContain("Highest scoring chunk");
      if (refit) expect(followup).not.toContain("Lower scoring chunk");
      else expect(followup).toContain("Lower scoring chunk");
      expect(promptSize(prompt, "linux", argument)).toBeLessThanOrEqual(promptLimit("linux"));
      expect(args).toContain("same-thread");
      expect(f.knowledge.search).toHaveBeenCalledOnce();
      expect(f.knowledge.check).toHaveBeenCalledOnce();
      f.finish("Final answer");
      await f.done();
      expect(
        (await f.sessions.get(id)).messages
          .filter((message) => message.role === "notice")
          .map((message) => message.text),
      ).toEqual([S.knowledgePrompt.retrieved(2)]);
      expect(
        f.events.filter((event) => event.type === "message" && event.message.role === "notice"),
      ).toHaveLength(1);
      await f.send(id);
      await f.waitSpawn(3);
      expect(f.start.mock.calls[2][1].join(" ")).not.toContain("<knowledge>");
      expect(f.knowledge.search).toHaveBeenCalledTimes(2);
      f.finish("Next user answer");
      await f.done(2);
    },
  );
}

it.each([3, 4, 5])(
  "preserves the chain reservation with %i slots before a retry",
  async (slots) => {
    const f = await fixture();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.knowledge.search.mockResolvedValue([
      { file: "answer.txt", text: "Reference answer", score: 1 },
    ]);
    const original = await f.sessions.create({
      agentId: f.agent.id,
      agentName: "Ada",
      agentBackend: "claude",
      projectId: f.project.id,
      text: "Earlier attempt",
    });
    const messages = Array.from({ length: MAX_SESSION_MESSAGES - slots }, (_, index) => ({
      ...original.messages[0],
      id: `old-${index}`,
    }));
    await fs.writeFile(
      join(root, "sessions", original.id, "session.json"),
      JSON.stringify({ ...original, messages }),
    );
    await f.send(original.id);
    await f.waitSpawn();
    expect(f.input(0)).toContain("<knowledge>");
    const notices = slots === 5 ? 1 : 0;
    expect(
      (await f.sessions.get(original.id)).messages.filter((message) => message.role === "notice"),
    ).toHaveLength(notices);
    f.finish("Final answer");
    await f.done();
    expect(f.events.at(-1)?.type).toBe("done");
    expect((await f.sessions.get(original.id)).messages).toHaveLength(
      MAX_SESSION_MESSAGES - slots + 2 + notices,
    );
  },
);

it("omits a blank text part and allows calls from a follow-up", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block());
  await f.waitSpawn(2);
  f.finish(block());
  await f.waitSpawn(3);
  f.finish("Done");
  await f.done();
  expect((await f.sessions.get(id)).messages.map(({ role }) => role)).toEqual([
    "user",
    "tool",
    "tool",
    "agent",
  ]);
  expect(f.execute).toHaveBeenCalledTimes(2);
});
it.each([true, false])(
  "runs at most five calls and allows only one final follow-up, same reply=%s",
  async (together) => {
    const f = await fixture();
    const id = await f.send();
    await f.waitSpawn();
    if (together) {
      f.finish(Array(50).fill(block()).join("\n"));
      await f.waitSpawn(2);
    } else
      for (let i = 0; i < MAX_TOOL_CALLS; i++) {
        f.finish(block());
        await f.waitSpawn(i + 2);
      }
    const finalIndex = together ? 1 : 5;
    expect(f.input(finalIndex)).toContain(S.tools.custom.results.limit);
    expect(f.execute).toHaveBeenCalledTimes(5);
    f.finish("Answer without further execution\n" + block());
    await f.done();
    expect(f.start).toHaveBeenCalledTimes(finalIndex + 1);
    expect(f.execute).toHaveBeenCalledTimes(5);
    expect((await f.sessions.trace(id))?.end).toEqual({
      reason: "limit",
      limit: S.sessions.trace.toolLimit,
    });
    const rows = (await f.sessions.get(id)).messages.filter((message) => message.role === "tool");
    expect(rows).toHaveLength(together ? 6 : 5);
    if (together)
      for (const row of rows.slice(5))
        expect(row.tool).toMatchObject({
          status: "refused",
          detail: S.tools.custom.details.skipped(45),
        });
    expect((await f.sessions.get(id)).messages.at(-1)?.text).toBe(
      "Answer without further execution",
    );
    expect(f.runner.busy()).toBe(false);
    await f.send(id);
    await f.waitSpawn(finalIndex + 2);
    f.finish("Still usable");
    await f.done(2);
    expect((await f.sessions.get(id)).messages.at(-1)?.text).toBe("Still usable");
  },
);
it("ends the last follow-up even if it contains only more tool fences", async () => {
  const f = await fixture();
  await f.send();
  await f.waitSpawn();
  f.finish(Array(5).fill(block()).join("\n"));
  await f.waitSpawn(2);
  f.finish(block());
  await f.done();
  expect(f.runner.busy()).toBe(false);
  expect(f.execute).toHaveBeenCalledTimes(5);
  expect(f.events.at(-1)?.type).toBe("done");
});
it("unknown names and invalid blocks become refused rows and cannot make an endless chain", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block("missing") + '\n```loom-tool\n{"tool":"read","input":1}\n```');
  await f.waitSpawn(2);
  expect(
    (await f.sessions.get(id)).messages
      .filter((message) => message.role === "tool")
      .map((message) => message.tool.detail),
  ).toEqual(["Unknown tool", "Input must be a string"]);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.execute.mock.calls[0][0]).toBeUndefined();
  f.finish(Array(3).fill("```loom-tool\nbad\n```").join("\n"));
  await f.waitSpawn(3);
  expect(f.input(2)).toContain(S.tools.custom.results.limit);
  f.finish(block());
  await f.done();
  expect(f.start).toHaveBeenCalledTimes(3);
});
it("stopAll aborts the executing tool, persists Stopped, and ends without following up", async () => {
  const f = await fixture();
  const started = deferred<AbortSignal>();
  f.execute.mockImplementationOnce(async (_tool, _input, signal) => {
    started.resolve(signal);
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { status: "failed", detail: "Stopped", output: "partial output", durationMs: 9 };
  });
  const id = await f.send();
  await f.waitSpawn();
  f.finish("Working\n" + block());
  const signal = await started.promise;
  expect(f.runner.busy()).toBe(true);
  const overlaps: SessionEvent[] = [];
  await f.runner.send(
    id,
    { agentId: f.agent.id, projectId: f.project.id, text: "Overlap" },
    (event) => overlaps.push(event),
    { tools: true },
  );
  expect(overlaps).toEqual([{ sessionId: id, type: "error", code: "busy" }]);
  await expect(f.runner.updateMemory(id)).rejects.toMatchObject({ code: "busy" });
  f.runner.stopAll();
  expect(signal.aborted).toBe(true);
  await f.done();
  const row = (await f.sessions.get(id)).messages.at(-1);
  expect(row).toMatchObject({
    role: "tool",
    text: "partial output",
    tool: { status: "failed", detail: "Stopped" },
  });
  expect(f.events.at(-2)).toMatchObject({ type: "message", message: row });
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  expect(f.start).toHaveBeenCalledOnce();
  expect(f.runner.busy()).toBe(false);
});
it.each(["failed", "timeout"] as const)(
  "a follow-up %s ends the chain and preserves stored rows",
  async (code) => {
    const f = await fixture("claude", 1000);
    const id = await f.send();
    await f.waitSpawn();
    if (code === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    f.finish("Reading\n" + block());
    await f.waitSpawn(2);
    await expect(f.runner.updateMemory(id)).rejects.toMatchObject({ code: "busy" });
    if (code === "failed") f.finish("", true);
    else await vi.advanceTimersByTimeAsync(1000);
    await f.done();
    expect(f.events.at(-1)).toMatchObject({ type: "error", code });
    expect((await f.sessions.get(id)).messages.map(({ role }) => role)).toEqual([
      "user",
      "agent",
      "tool",
    ]);
    expect(f.runner.busy()).toBe(false);
  },
);
it("starts a fresh normal timeout for every follow-up", async () => {
  const f = await fixture("claude", 1000);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await f.send();
  await f.waitSpawn();
  await vi.advanceTimersByTimeAsync(800);
  f.finish(block());
  await f.waitSpawn(2);
  await vi.advanceTimersByTimeAsync(300);
  expect(f.runner.busy()).toBe(true);
  expect(f.events.some((event) => event.type === "error")).toBe(false);
  f.finish("Done");
  await f.done();
});
it("ignores duplicate result and close events from an earlier turn while following up", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block());
  await f.waitSpawn(2);
  f.finish(block(), false, 0);
  f.children[0].emit("close", 0);
  expect(f.runner.busy()).toBe(true);
  f.finish("Done");
  await f.done();
  expect(f.execute).toHaveBeenCalledOnce();
  expect((await f.sessions.get(id)).usage).toMatchObject({ tokensIn: 24, tokensOut: 14 });
});
it("never executes fences on a failed visible turn", async () => {
  const f = await fixture("codex");
  const id = await f.send();
  await f.waitSpawn();
  f.finish("Partial\n" + block(), true);
  await f.done();
  expect(f.execute).not.toHaveBeenCalled();
  expect((await f.sessions.get(id)).messages.at(-1)).toMatchObject({
    role: "agent",
    failed: true,
    text: "Partial",
  });
});
it.each(["scheduled", "workflow"])(
  "%s calls use the default disabled tools option and leave fences untouched",
  async () => {
    const f = await fixture();
    const result = await f.runner.send(
      null,
      { agentId: f.agent.id, text: "Background task" },
      (event) => f.events.push(event),
      { title: "Fixture run", timeoutMs: 10000 },
    );
    await f.waitSpawn();
    expect(f.start.mock.calls[0][1].join(" ")).not.toContain("loom-tool");
    f.finish(block());
    await f.done();
    expect(f.execute).not.toHaveBeenCalled();
    expect(
      "sessionId" in result && (await f.sessions.get(result.sessionId)).messages.at(-1)?.text,
    ).toBe(block());
  },
);
it("the hidden memory turn neither receives tool instructions nor executes tool fences", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.waitSpawn();
  f.finish("First answer");
  await f.done();
  const pending = f.runner.updateMemory(id);
  await f.waitSpawn(2);
  expect(f.start.mock.calls[1][1].join(" ")).not.toContain("```loom-tool");
  f.finish(block());
  expect(await pending).toEqual({ outcome: "updated" });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.events.filter((event) => event.type === "started")).toHaveLength(1);
});
it("an agent without custom tools preserves the original turn path even with tools enabled", async () => {
  const f = await fixture();
  f.agent.tools.custom = [];
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block());
  await f.done();
  expect((await f.sessions.get(id)).messages.at(-1)?.text).toBe(block());
  expect(f.events.map((event) => event.type)).toEqual(["started", "done"]);
  expect(f.execute).not.toHaveBeenCalled();
});
it("never executes a call for which the session has no room to store a tool row", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.waitSpawn();
  f.finish("Initial");
  await f.done();
  const saved = await f.sessions.get(id);
  saved.messages = Array.from({ length: MAX_SESSION_MESSAGES - 3 }, (_, i) => ({
    id: `message-${i}`,
    role: "agent",
    text: "Old",
    createdAt: saved.createdAt,
  }));
  await fs.writeFile(join(root, "sessions", id, "session.json"), JSON.stringify(saved));
  await f.send(id);
  await f.waitSpawn(2);
  f.finish("Reading\n" + block());
  await f.done(2);
  expect(f.execute).not.toHaveBeenCalled();
  expect((await f.sessions.get(id)).messages).toHaveLength(MAX_SESSION_MESSAGES - 1);
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});

it("keeps the session active while saving tool rows and stops before the next call", async () => {
  const f = await fixture();
  const save = deferred();
  const reached = deferred();
  const append = f.sessions.appendMessage.bind(f.sessions);
  vi.spyOn(f.sessions, "appendMessage").mockImplementation(async (...args) => {
    if (args[1].role === "tool") {
      reached.resolve();
      await save.promise;
    }
    return append(...args);
  });
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block() + "\n" + block());
  await reached.promise;
  expect(f.runner.busy()).toBe(true);
  await expect(f.runner.updateMemory(id)).rejects.toMatchObject({ code: "busy" });
  f.runner.stopAll();
  expect(f.runner.busy()).toBe(true);
  save.resolve();
  await f.done();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.start).toHaveBeenCalledOnce();
  expect(f.runner.busy()).toBe(false);
});
it("fails the chain if a tool row cannot be saved and does not run subsequent calls", async () => {
  const f = await fixture();
  const append = f.sessions.appendMessage.bind(f.sessions);
  vi.spyOn(f.sessions, "appendMessage").mockImplementation(async (...args) => {
    if (args[1].role === "tool") throw new Error("Fixture write failure");
    return append(...args);
  });
  await f.send();
  await f.waitSpawn();
  f.finish(block() + "\n" + block());
  await f.done();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.start).toHaveBeenCalledOnce();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  expect(f.runner.busy()).toBe(false);
});

it.each([4, 5, 6])(
  "reserves three message slots and ends without follow-up when only %i slots remain",
  async (remaining) => {
    const f = await fixture();
    const id = await f.send();
    await f.waitSpawn();
    f.finish("Initial");
    await f.done();
    const saved = await f.sessions.get(id);
    saved.messages = Array.from({ length: MAX_SESSION_MESSAGES - remaining }, (_, i) => ({
      id: `message-${i}`,
      role: "agent",
      text: "Old",
      createdAt: saved.createdAt,
    }));
    await fs.writeFile(join(root, "sessions", id, "session.json"), JSON.stringify(saved));
    await f.send(id);
    await f.waitSpawn(2);
    f.finish(Array(50).fill(block()).join("\n"));
    await f.done(2);
    expect(f.execute).toHaveBeenCalledTimes(remaining - 4);
    expect((await f.sessions.get(id)).messages).toHaveLength(MAX_SESSION_MESSAGES - 3);
    expect(f.start).toHaveBeenCalledTimes(2);
    expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
    expect(f.runner.busy()).toBe(false);
    await f.send(id);
    await f.waitSpawn(3);
    f.finish("Next answer");
    await f.done(3);
  },
);
it("preserves a completed executor result when stopAll races its return", async () => {
  const f = await fixture();
  f.execute.mockImplementationOnce(async () => {
    f.runner.stopAll();
    return { status: "ok", detail: "File read", output: "Complete output", durationMs: 1 };
  });
  const id = await f.send();
  await f.waitSpawn();
  f.finish(block());
  await f.done();
  expect((await f.sessions.get(id)).messages.at(-1)).toMatchObject({
    text: "Complete output",
    tool: { status: "ok", detail: "File read" },
  });
  expect(f.start).toHaveBeenCalledOnce();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});
it("honors a synchronous stopAll in a follow-up started callback", async () => {
  const f = await fixture();
  let started = 0;
  await f.runner.send(
    null,
    { agentId: f.agent.id, text: "Question" },
    (event) => {
      f.events.push(event);
      if (event.type === "started" && ++started === 2) f.runner.stopAll();
    },
    { tools: true },
  );
  await f.waitSpawn();
  f.finish(block());
  await f.done();
  expect(f.start).toHaveBeenCalledOnce();
  expect(f.runner.busy()).toBe(false);
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});
it.each(["failed", "stopped"])(
  "strips tool blocks from a %s follow-up's stored partial reply",
  async (outcome) => {
    const f = await fixture("codex");
    const id = await f.send();
    await f.waitSpawn();
    f.finish(block());
    await f.waitSpawn(2);
    if (outcome === "failed") f.finish("Partial answer\n" + block(), true);
    else {
      f.line(
        {
          type: "item.completed",
          item: { type: "agent_message", text: "Partial answer\n" + block() },
        },
        1,
      );
      f.runner.stopAll();
    }
    await f.done();
    expect((await f.sessions.get(id)).messages.at(-1)).toMatchObject({
      role: "agent",
      text: "Partial answer",
      failed: true,
    });
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.start).toHaveBeenCalledTimes(2);
  },
);

it.each(["claude", "codex", "gemini"] as const)(
  "%s retains retrieved knowledge throughout a tool chain and records it only on success",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.knowledgeBase = { folder: root };
    f.knowledge.search.mockResolvedValue([
      { file: "guide.txt", text: "Retained passage", score: 1 },
    ]);
    const id = await f.send();
    await f.waitSpawn();
    expect(f.input(0)).toContain("Retained passage");
    expect((await f.sessions.get(id)).knowledgeKeys ?? []).toEqual([]);
    f.finish(block());
    await f.waitSpawn(2);
    expect(f.input(1)).toContain("Retained passage");
    expect(f.knowledge.search).toHaveBeenCalledTimes(1);
    expect((await f.sessions.get(id)).knowledgeKeys ?? []).toEqual([]);
    f.finish("Done");
    await f.done();
    expect((await f.sessions.get(id)).knowledgeKeys).toHaveLength(1);
  },
);

it.each(["claude", "codex", "gemini"] as const)(
  "%s does not record knowledge when a tool follow-up fails",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.knowledgeBase = { folder: root };
    f.knowledge.search.mockResolvedValue([
      { file: "guide.txt", text: "Retained passage", score: 1 },
    ]);
    const id = await f.send();
    await f.waitSpawn();
    f.finish(block());
    await f.waitSpawn(2);
    f.finish("Failure", true);
    await f.done();
    expect((await f.sessions.get(id)).knowledgeKeys ?? []).toEqual([]);
  },
);

it("records passages newly fitted on a tool follow-up", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: root };
  const matches = [
    { file: "high.txt", text: "Highest scoring chunk", score: 1 },
    { file: "low.txt", text: "Lower scoring chunk", score: 0.5 },
  ];
  f.knowledge.search.mockResolvedValue(matches);
  const base =
    agentPrompt(f.agent) +
    "\n\n" +
    projectContext(f.project) +
    toolsPrompt(f.agent.tools.custom, true);
  const original = f.agent.harness.does;
  f.agent.harness.does += "h".repeat(
    promptLimit("linux") - promptSize(knowledgeBlock(matches.slice(0, 1)) + base, "linux"),
  );
  const id = await f.send();
  await f.waitSpawn();
  const initial = f.input(0);
  expect(initial).toContain("Highest scoring chunk");
  expect(initial).not.toContain("Lower scoring chunk");
  f.agent.harness.does = original;
  f.finish(block());
  await f.waitSpawn(2);
  expect(f.input(1)).toContain("Lower scoring chunk");
  expect(f.knowledge.search).toHaveBeenCalledOnce();
  f.finish("Done");
  await f.done();
  expect((await f.sessions.get(id)).knowledgeKeys).toHaveLength(2);
});

it("passes a workflow agent's terminal setting to provider arguments", async () => {
  const f = await fixture();
  f.agent.tools.terminal = { permission: "allowed", allowedCommands: "git,npm" };
  const workflow = {
    ...workflowInput({ steps: [workflowStep({ agentId: f.agent.id, projectId: f.project.id })] }),
    id: "review",
    createdAt: workflowDate,
    updatedAt: workflowDate,
  };
  const engine = createWorkflowRunner({
    workflows: {
      get: async () => workflow,
      latestRun: async () => undefined,
      writeRun: async () => true,
    },
    runner: f.runner,
    agents: { get: async () => f.agent },
    projects: { get: async () => f.project },
  });
  try {
    expect(await engine.run(workflow.id)).toMatchObject({ ok: true });
    await f.waitSpawn();
    const args = f.start.mock.calls[0][1];
    expect(args[args.indexOf("--allowedTools") + 1]).toContain("Bash(git:*),Bash(npm:*)");
    f.finish("Finished");
    await vi.waitFor(() => expect(engine.isRunning(workflow.id)).toBe(false));
  } finally {
    await engine.stop();
  }
});
