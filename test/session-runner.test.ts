import type { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { AgentFileStore } from "../src/agent-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import { executeTool } from "../src/tools/tool-executor.js";
import type { GuardrailRule } from "../src/guardrails/guardrails.js";
import * as guardrailFiles from "../src/guardrails/guardrail-files.js";
import { guardrailHookOutput } from "../src/guardrails/tool-guardrails.js";
import { developerInstructions, tomlString } from "../src/sessions/codex-session.js";
import * as sessionUsage from "../src/sessions/session-usage.js";
import * as contextFiles from "../src/context-file-reader.js";
import * as projectFolders from "../src/project-folder.js";
import * as claudeSessions from "../src/sessions/claude-session.js";
import * as codexSessions from "../src/sessions/codex-session.js";
import * as geminiSessions from "../src/sessions/gemini-session.js";
import { folderLock, FOLDER_LOCK_WARNING } from "../src/sessions/folder-lock.js";
import type { SessionAdapter } from "../src/sessions/session-adapter.js";
import {
  KNOWLEDGE_SEARCH_BUDGET_MS,
  KnowledgeSearch,
  type KnowledgeMatch,
} from "../src/knowledge-search.js";
import { agentPrompt } from "../src/agents/agent-prompt.js";
import { memoryBlock, promptLimit, promptSize } from "../src/agents/agent-memory.js";
import { knowledgeBlock } from "../src/agents/knowledge-prompt.js";
import { continuationContext, fitContinuationBlock } from "../src/sessions/session-continuation.js";
import { projectContext } from "../src/projects/context.js";
import type { SavedProject } from "../src/projects/project.js";
import {
  MAX_SESSION_MESSAGES,
  sessionAtLimit,
  type SessionEvent,
} from "../src/sessions/session.js";
import { BACKENDS, backendFor } from "../src/agents/agent-data.js";
import { agentDraft } from "../src/agents/agent.js";
import { S, SESSION_MODEL_PRICING } from "../src/strings.js";
import { fakeEmbedder } from "./knowledge-embed-fixtures.js";
import { identity, savedAgent, deferred, fakeKeychain, draft } from "./agent-fixtures.js";
import {
  claudeFixture,
  codexFixture,
  geminiFixture,
  fakeToken,
  sessionSpawnFixture,
} from "./cli-fixtures.js";

vi.mock("../src/sessions/folder-lock.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/sessions/folder-lock.js")>()),
  folderLock: { locked: false, bwrap: undefined },
}));

let root: string;
const scratchDirectories: string[] = [];
const runners: ReturnType<typeof createSessionRunner>[] = [];
const childFixtures: ReturnType<typeof sessionSpawnFixture>[] = [];
beforeEach(async () => {
  Object.assign(folderLock, { locked: false, bwrap: undefined });
  root = await fs.mkdtemp(join(tmpdir(), "loom-turn-"));
});
afterEach(async () => {
  runners.splice(0).forEach((runner) => runner.stopAll());
  for (const fixture of childFixtures.splice(0))
    for (const child of fixture.children) child.emit("close", 0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    scratchDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(
  backend: "claude" | "codex" | "gemini" | "gpt" = "claude",
  platform: NodeJS.Platform = "linux",
  knowledgeBudgetMs?: number,
  traceFlushMs?: number,
) {
  const claude = claudeFixture();
  const codex = codexFixture();
  const gemini = geminiFixture();
  await gemini.key.save("test-key-123");
  vi.spyOn(claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  vi.spyOn(codex.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    method: "chatgpt",
  });
  vi.spyOn(codex.cli, "models").mockResolvedValue({
    models: [
      { id: "model-id", label: "Model" },
      { id: "gpt-6.2-sol", label: "Model 2" },
    ],
    defaultModel: "model-id",
  });
  const agent = savedAgent({ backend: { id: backend, model: "model-id" } });
  const agents = {
    list: vi.fn(async () => [agent]),
    readMemory: vi.fn(async () => ({ text: "", overLimit: false })),
    claimCodexModelNotice: async (_id: string, _model: string) => false,
    appendMemory: vi.fn<AgentFileStore["appendMemory"]>(async () => "added"),
  };
  const projects = { list: vi.fn(async (): Promise<SavedProject[]> => []) };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const child = sessionSpawnFixture();
  childFixtures.push(child);
  const workspace = await sessions.ensureWorkspace();
  const kill = vi.fn<typeof process.kill>(() => true);
  const knowledge = {
    search: vi.fn<(id: string, prompt: string, signal?: AbortSignal) => Promise<KnowledgeMatch[]>>(
      async () => [],
    ),
    check: vi.fn<(id: string) => unknown>(() => undefined),
  };
  const execute = vi.fn(executeTool);
  const settings = { current: { guardrails: [] as GuardrailRule[] } };
  const runner = createSessionRunner({
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    agents,
    projects,
    sessions,
    workspace,
    spawn: child.start,
    kill,
    platform,
    knowledge,
    knowledgeBudgetMs,
    traceFlushMs,
    executeTool: execute,
    settings,
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const emit = (event: SessionEvent) => {
    events.push(event);
  };
  const send = async (id: string | null = null, text = "Hello", projectId?: string) => {
    const result = await runner.send(
      id,
      { agentId: agent.id, text, ...(projectId ? { projectId } : {}) },
      emit,
    );
    if (!("sessionId" in result)) throw new Error("Unsupported fixture agent");
    return result;
  };
  const spawned = (count = 1) => vi.waitFor(() => expect(child.start).toHaveBeenCalledTimes(count));
  const done = (count = 1) =>
    vi.waitFor(() =>
      expect(
        events.filter((event) => event.type === "done" || event.type === "error"),
      ).toHaveLength(count),
    );
  const result = (text = "Answer") =>
    child.line({
      type: "result",
      subtype: "success",
      is_error: false,
      result: text,
      session_id: "claude-thread",
    });
  const delta = (text = "Part") =>
    child.line({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
  return {
    ...child,
    kill,
    agent,
    agents,
    projects,
    sessions,
    workspace,
    runner,
    claude,
    codex,
    gemini,
    knowledge,
    events,
    emit,
    send,
    spawned,
    done,
    result,
    delta,
    execute,
    settings,
  };
}
async function lockedClaudeFixture() {
  const f = await fixture();
  Object.assign(folderLock, { locked: true, bwrap: "/fake/bwrap" });
  f.claude.env.HOME = f.claude.home;
  f.agent.tools.terminal.permission = "full";
  return f;
}
function scratchFromArgs(args: string[]) {
  expect(args).toContain("--setenv");
  expect(args[args.indexOf("--setenv") + 1]).toBe("TMPDIR");
  const directory = args[args.indexOf("--setenv") + 2];
  scratchDirectories.push(directory);
  expect(dirname(directory)).toBe(tmpdir());
  expect(directory).toMatch(/[/\\]loom-claude-[^/\\]+$/);
  return directory;
}

const blockingRule: GuardrailRule = {
  id: "blocked",
  name: "Private data",
  type: "phrase",
  pattern: "sensitive",
  action: "hold",
  enabled: true,
};
function rulesFromArgs(args: string[]) {
  expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  const hook = settings.hooks.PreToolUse[0];
  expect(hook).toMatchObject({ matcher: "*", hooks: [{ type: "command", timeout: 10 }] });
  const command = hook.hooks[0].command as string;
  expect(command).toContain("ELECTRON_RUN_AS_NODE=1");
  expect(command).toContain("guardrail-hook.js");
  const path = command.match(/'([^']+[/\\]rules\.json)' '[a-f0-9]{64}' \|\|/)![1];
  scratchDirectories.push(dirname(path));
  return path;
}

it.each(["agent", "global"] as const)(
  "enables the Claude hook for effective %s rules and preserves all other args",
  async (scope) => {
    const f = await fixture();
    if (scope === "agent")
      f.agent.guardrails = [blockingRule, { ...blockingRule, id: "off", enabled: false }];
    else f.settings.current.guardrails = [blockingRule];
    await f.send();
    await f.spawned();
    const args = f.start.mock.calls[0][1],
      path = rulesFromArgs(args);
    expect(args).not.toContain("--safe-mode");
    expect(args).toContain("--disable-slash-commands");
    expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual([blockingRule]);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(dirname(path))).mode & 0o777).toBe(0o700);
    const baseline = claudeSessions.claudeSession(f.claude.cli).args({
      prompt: args[args.indexOf("--system-prompt") + 1],
      model: "model-id",
      cwd: f.workspace,
      terminal: f.agent.tools.terminal,
    });
    const withoutHook = args.filter(
      (arg, index) =>
        arg !== "--disable-slash-commands" &&
        arg !== "--settings" &&
        index !== args.indexOf("--settings") + 1,
    );
    expect(withoutHook).toEqual(baseline.filter((arg) => arg !== "--safe-mode"));
    f.result();
    await f.done();
  },
);
it("writes all 200 enabled effective rules, including repeated global and agent ids", async () => {
  const f = await fixture();
  f.settings.current.guardrails = Array.from({ length: 100 }, (_, index) => ({
    ...blockingRule,
    id: String(index),
  }));
  f.agent.guardrails = Array.from({ length: 100 }, (_, index) => ({
    ...blockingRule,
    id: String(index),
    pattern: "agent-private",
  }));
  await f.send();
  await f.spawned();
  const rules = JSON.parse(await fs.readFile(rulesFromArgs(f.start.mock.calls[0][1]), "utf8"));
  expect(rules).toEqual([...f.settings.current.guardrails, ...f.agent.guardrails]);
  expect(guardrailHookOutput(JSON.stringify({ tool_input: { command: "safe" } }), rules)).toBe("");
  for (const command of ["sensitive", "agent-private"]) {
    expect(
      JSON.parse(guardrailHookOutput(JSON.stringify({ tool_input: { command } }), rules)),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  }
  f.result();
  await f.done();
});
it.each(["absent", "disabled", "grading"] as const)(
  "retains exactly the original Claude args for %s rules",
  async (mode) => {
    const f = await fixture();
    if (mode !== "absent") f.agent.guardrails = [{ ...blockingRule, enabled: mode === "grading" }];
    await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, {
      grading: mode === "grading",
    });
    await f.spawned();
    const args = f.start.mock.calls[0][1];
    expect(args).toEqual(
      claudeSessions.claudeSession(f.claude.cli).args({
        prompt: args[args.indexOf("--system-prompt") + 1],
        model: "model-id",
        cwd: f.workspace,
        terminal: f.agent.tools.terminal,
        noTools: mode === "grading",
      }),
    );
    expect(args).toContain("--safe-mode");
    expect(args).not.toContain("--settings");
    expect(args).not.toContain("--disable-slash-commands");
    f.result();
    await f.done();
  },
);
it.each(["mac", "bwrap"] as const)(
  "combines a guarded Claude turn with the %s folder lock",
  async (lock) => {
    const f = await lockedClaudeFixture();
    if (lock === "mac") Object.assign(folderLock, { locked: true, bwrap: undefined });
    f.agent.guardrails = [blockingRule];
    await f.send();
    await f.spawned();
    const args = f.start.mock.calls[0][1],
      path = rulesFromArgs(args);
    if (lock === "mac")
      expect(JSON.parse(args[args.indexOf("--settings") + 1])).toMatchObject({
        sandbox: { enabled: true },
        permissions: { blockWritesOutsideWorkingDirectories: true },
      });
    else {
      scratchFromArgs(args);
      const at = args.indexOf(dirname(path));
      expect(args.slice(at - 1, at + 2)).toEqual(["--ro-bind", dirname(path), dirname(path)]);
      expect(at).toBeLessThan(args.indexOf("--remount-ro"));
      expect(args[args.indexOf("--") + 1]).toBe("/fake/bin/claude");
    }
    f.result();
    await f.done();
  },
);
it.each(["done", "failure", "Stop", "stopAll", "timeout", "error"] as const)(
  "cleans guardrail rules after %s and child close",
  async (outcome) => {
    const f = await fixture();
    f.agent.guardrails = [blockingRule];
    if (outcome === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sessionId } = await f.send();
    await f.spawned();
    const directory = dirname(rulesFromArgs(f.start.mock.calls[0][1]));
    if (outcome === "done") f.result();
    else if (outcome === "failure") f.line({ type: "result", subtype: "error", is_error: true });
    else if (outcome === "Stop") f.runner.stop(sessionId);
    else if (outcome === "stopAll") f.runner.stopAll();
    else if (outcome === "timeout") await vi.advanceTimersByTimeAsync(600_000);
    else f.children[0].emit("error", new Error("fixture failure"));
    await f.done();
    expect(existsSync(directory)).toBe(true);
    f.children[0].emit("close", outcome === "done" ? 0 : 1);
    await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
  },
);
it.each(["throw", "error event"] as const)(
  "cleans guardrail rules on spawn failure: %s",
  async (failure) => {
    const f = await fixture();
    f.agent.guardrails = [blockingRule];
    if (failure === "throw")
      f.start.mockImplementationOnce(() => {
        throw new Error("fixture spawn failure");
      });
    await f.send();
    await f.spawned();
    const directory = dirname(rulesFromArgs(f.start.mock.calls[0][1]));
    if (failure === "error event") {
      Object.assign(f.children[0], { pid: undefined });
      f.children[0].emit("error", new Error("fixture spawn failure"));
    }
    await f.done();
    await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
  },
);
it("cleans rules if Stop arrives during rules preparation", async () => {
  const f = await fixture();
  f.agent.guardrails = [blockingRule];
  const prepared = deferred<string>(),
    gate = deferred<void>(),
    prepare = guardrailFiles.prepareGuardrailDirectory;
  vi.spyOn(guardrailFiles, "prepareGuardrailDirectory").mockImplementationOnce(async (rules) => {
    const files = await prepare(rules);
    prepared.resolve(files.directory);
    await gate.promise;
    return files;
  });
  const { sessionId } = await f.send();
  const directory = await prepared.promise;
  scratchDirectories.push(directory);
  f.runner.stop(sessionId);
  gate.resolve();
  await f.done();
  await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
  expect(f.start).not.toHaveBeenCalled();
});
it.each(["flag", "hold"] as const)(
  "records a native %s match as blocked without holding the reply",
  async (action) => {
    const f = await fixture("claude", "linux", undefined, 1);
    f.agent.guardrails = [{ ...blockingRule, action }];
    const { sessionId } = await f.send();
    await f.spawned();
    const event = {
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "blocked", name: "Bash", input: { command: "echo sensitive" } },
        ],
      },
    };
    f.line(event);
    f.line(event);
    await vi.waitFor(async () =>
      expect((await f.sessions.trace(sessionId))?.steps.some((step) => step.kind === "tool")).toBe(
        true,
      ),
    );
    const pending = (await f.sessions.trace(sessionId))!;
    expect(pending.steps.filter((step) => step.kind === "guardrail")).toEqual([]);
    expect(JSON.stringify(pending)).not.toContain("sensitive");
    expect(JSON.stringify(f.events)).not.toContain('"blocked"');
    const denial = {
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "blocked",
            content:
              action === "hold"
                ? [{ type: "text", text: S.guardrails.blocked(blockingRule.name) }]
                : `PreToolUse hook: ${S.guardrails.blocked(blockingRule.name)}`,
          },
        ],
      },
    };
    f.line(denial);
    f.line(denial);
    f.result("Safe reply");
    await f.done();
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: "Safe reply",
      guardrail: { rules: [], held: false, blocked: [blockingRule.name] },
    });
    expect(
      (await f.sessions.trace(sessionId))?.steps.filter((step) => step.kind === "guardrail"),
    ).toEqual([
      expect.objectContaining({ outcome: "blocked", action, rules: [blockingRule.name] }),
    ]);
    expect(
      (await f.sessions.trace(sessionId))?.steps.find((step) => step.kind === "tool"),
    ).toMatchObject({ input: S.guardrails.redacted });
    expect(JSON.stringify(await f.sessions.trace(sessionId))).not.toContain("sensitive");
  },
);
it("still holds a reply that matches after a native call was blocked", async () => {
  const f = await fixture();
  f.agent.guardrails = [blockingRule];
  await f.send();
  await f.spawned();
  f.line({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", id: "blocked", name: "Write", input: { content: "sensitive" } },
      ],
    },
  });
  f.line({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "blocked",
          content: S.guardrails.blocked(blockingRule.name),
        },
      ],
    },
  });
  f.result("sensitive reply");
  await f.done();
  expect(f.events.at(-1)).toMatchObject({
    type: "done",
    message: {
      guardrail: { rules: [blockingRule.name], held: true, blocked: [blockingRule.name] },
    },
  });
});
it.each(
  ["flag", "hold"].flatMap((action) =>
    ["failed open", "missing end"].map((ending) => ({ action: action as "flag" | "hold", ending })),
  ),
)("treats a $action match as normal when the hook has $ending", async ({ action, ending }) => {
  const f = await fixture();
  f.agent.guardrails = [
    { ...blockingRule, action },
    { ...blockingRule, id: "output", name: "Output rule", pattern: "leaked", action: "flag" },
  ];
  const { sessionId } = await f.send();
  await f.spawned();
  const input = { command: "echo sensitive" };
  f.line({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "pending", name: "Bash", input }] },
  });
  if (ending === "failed open")
    f.line({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "pending", content: "leaked output" }],
      },
    });
  f.result("Safe reply");
  await f.done();
  const guardrail = {
    held: action === "hold",
    rules: [blockingRule.name, ...(ending === "failed open" ? ["Output rule"] : [])],
  };
  expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({ guardrail });
  expect(f.events.at(-1)).toMatchObject({ type: "done", message: { guardrail } });
  const trace = (await f.sessions.trace(sessionId))!;
  expect(
    trace.steps.filter((step) => step.kind === "guardrail").map((step) => step.outcome),
  ).toEqual([
    action === "hold" ? "held" : "flagged",
    ...(ending === "failed open" ? ["flagged"] : []),
  ]);
  expect(trace.steps.find((step) => step.kind === "tool")).toMatchObject({
    input: JSON.stringify(input),
  });
  expect(JSON.stringify(f.events)).not.toContain('"blocked"');
});
it("confirms each hooked tool separately when results arrive out of order", async () => {
  const f = await fixture();
  f.agent.guardrails = [blockingRule];
  const { sessionId } = await f.send();
  await f.spawned();
  for (const id of ["denied", "ran"])
    f.line({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name: id, input: { command: "sensitive" } }] },
    });
  for (const [id, output] of [
    ["ran", "Executed"],
    ["denied", S.guardrails.blocked(blockingRule.name)],
  ]) {
    f.line({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: output }] },
    });
  }
  f.result("Safe reply");
  await f.done();
  expect(f.events.at(-1)).toMatchObject({
    type: "done",
    message: {
      guardrail: { held: true, rules: [blockingRule.name], blocked: [blockingRule.name] },
    },
  });
  expect(
    (await f.sessions.trace(sessionId))?.steps
      .filter((step) => step.kind === "tool")
      .map((step) => step.input),
  ).toEqual([S.guardrails.redacted, JSON.stringify({ command: "sensitive" })]);
});
it.each(["native", "custom"] as const)(
  "reports a %s block only on the first saved agent message",
  async (kind) => {
    const f = await fixture();
    f.agent.guardrails = [blockingRule];
    f.agent.tools.custom = [
      {
        id: "read",
        name: "read",
        description: "Read fixture",
        type: "file",
        path: join(root, "fixture"),
      },
    ];
    f.execute.mockResolvedValue({ status: "ok", output: "Safe result", durationMs: 0 });
    const sent = await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, {
      tools: true,
    });
    if (!("sessionId" in sent)) throw new Error("No session");
    await f.spawned();
    const call = (input: string) =>
      "```loom-tool\n" + JSON.stringify({ tool: "read", input }) + "\n```";
    if (kind === "native") {
      f.line({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "denied", name: "Bash", input: { command: "sensitive" } },
          ],
        },
      });
      f.line({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "denied",
              content: S.guardrails.blocked(blockingRule.name),
            },
          ],
        },
      });
    } else {
      f.result(call("sensitive"));
      await f.spawned(2);
    }
    f.result("Safe intermediate reply\n" + call("safe-input"));
    await f.spawned(kind === "native" ? 2 : 3);
    f.result("Safe final reply");
    await f.done();
    const messages = (await f.sessions.get(sent.sessionId)).messages;
    const replies = messages.filter((message) => message.role === "agent");
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({
      guardrail: { blocked: [blockingRule.name], held: false, rules: [] },
    });
    expect(replies[1]).not.toHaveProperty("guardrail");
    const emitted = f.events.flatMap((event) =>
      event.type === "message" || event.type === "done" ? [event.message] : [],
    );
    expect(
      emitted.filter((message) => message.role === "agent" && message.guardrail?.blocked),
    ).toHaveLength(1);
    expect(
      messages.find((message) => message.role === "tool" && message.tool.status === "ok"),
    ).toMatchObject({ tool: { input: "safe-input" } });
    expect(
      (await f.sessions.trace(sent.sessionId))?.steps.filter((step) => step.kind === "tool").at(-1),
    ).toMatchObject({ input: "safe-input" });
  },
);
it.each(["flag", "hold"] as const)("retains Codex native tool %s behavior", async (action) => {
  const f = await fixture("codex");
  f.agent.guardrails = [{ ...blockingRule, action }];
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "item.started",
    item: { id: "native", type: "command_execution", command: "echo sensitive" },
  });
  knowledgeReply(f, "Safe reply");
  await f.done();
  expect(f.events.at(-1)).toMatchObject({
    type: "done",
    message: { guardrail: { rules: [blockingRule.name], held: action === "hold" } },
  });
  expect(
    (await f.sessions.trace(sessionId))?.steps.filter((step) => step.kind === "guardrail"),
  ).toEqual([expect.objectContaining({ outcome: action === "hold" ? "held" : "flagged" })]);
});
it.each(["claude", "codex", "gemini"] as const)(
  "blocks custom and helper calls before execution for %s and reports results on follow-up",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.guardrails = [blockingRule];
    const helper = savedAgent({
      id: "helper",
      identity: identity({ name: "Helper", role: "Assist", color: "violet" }),
    });
    f.agents.list.mockResolvedValue([f.agent, helper]);
    f.agent.helpers = { agentIds: [helper.id], maxCalls: 2 };
    f.agent.tools.custom = [
      {
        id: "read",
        name: "read",
        description: "Read fixture",
        type: "file",
        path: join(root, "never-read"),
      },
    ];
    const reserve = vi.spyOn(f.sessions, "reserveHelperCall");
    const sent = await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, {
      tools: true,
    });
    if (!("sessionId" in sent)) throw new Error("No session");
    await f.spawned();
    const first =
      backend === "claude" ? dirname(rulesFromArgs(f.start.mock.calls[0][1])) : undefined;
    const calls = [
      { tool: "read", input: "sensitive" },
      { tool: "ask_helper", input: JSON.stringify({ agent: helper.id, task: "sensitive" }) },
    ];
    knowledgeReply(
      f,
      calls.map((call) => "```loom-tool\n" + JSON.stringify(call) + "\n```").join("\n"),
    );
    await f.spawned(2);
    expect(f.execute).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect((f.children[1].stdin as PassThrough).read().toString()).toContain(
      "Blocked by: Private data",
    );
    const rows = (await f.sessions.get(sent.sessionId)).messages.filter(
      (message) => message.role === "tool",
    );
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({
        text: "Blocked by: Private data",
        tool: { status: "refused", input: S.guardrails.redacted },
      });
    expect(JSON.stringify(rows)).not.toContain("sensitive");
    const second =
      backend === "claude" ? dirname(rulesFromArgs(f.start.mock.calls[1][1])) : undefined;
    if (first && second) {
      expect(second).not.toBe(first);
      f.children[0].emit("close", 0);
      await vi.waitFor(() => expect(existsSync(first)).toBe(false));
      expect(existsSync(second)).toBe(true);
    }
    knowledgeReply(f, "Safe final reply");
    await f.done();
    const toolSteps = (await f.sessions.trace(sent.sessionId))?.steps.filter(
      (step) => step.kind === "tool",
    );
    expect(toolSteps).toHaveLength(2);
    expect(toolSteps?.every((step) => step.input === S.guardrails.redacted)).toBe(true);
    expect(f.events.at(-1)).toMatchObject({
      type: "done",
      message: { guardrail: { held: false, rules: [], blocked: [blockingRule.name] } },
    });
    const steps = (await f.sessions.trace(sent.sessionId))?.steps.filter(
      (step) => step.kind === "guardrail",
    );
    expect(steps).toHaveLength(2);
    expect(steps?.every((step) => step.outcome === "blocked")).toBe(true);
    if (second) {
      f.children[1].emit("close", 0);
      await vi.waitFor(() => expect(existsSync(second)).toBe(false));
    }
  },
);
it("blocks an incomplete custom tool check even with Flag action", async () => {
  const f = await fixture("codex");
  f.agent.guardrails = [{ ...blockingRule, type: "regex", pattern: "y+z", action: "flag" }];
  f.agent.tools.custom = [
    {
      id: "read",
      name: "read",
      description: "Read fixture",
      type: "file",
      path: join(root, "never-read"),
    },
  ];
  await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, { tools: true });
  await f.spawned();
  knowledgeReply(
    f,
    "```loom-tool\n" + JSON.stringify({ tool: "read", input: "x".repeat(9000) }) + "\n```",
  );
  await f.spawned(2);
  expect(f.execute).not.toHaveBeenCalled();
  expect((f.children[1].stdin as PassThrough).read().toString()).toContain(
    "couldn't be fully checked",
  );
  knowledgeReply(f);
  await f.done();
});

it.each(["normal", "non-zero close", "Stop", "timeout", "stopAll"] as const)(
  "cleans locked Claude scratch after the child's %s exit and preserves project files",
  async (exit) => {
    const f = await lockedClaudeFixture();
    if (exit === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sessionId } = await f.send();
    await f.spawned();
    expect(f.start.mock.calls[0][0]).toBe("/fake/bwrap");
    const directory = scratchFromArgs(f.start.mock.calls[0][1]);
    await fs.mkdir(join(directory, "nested"));
    await fs.writeFile(join(directory, "nested", "scratch.txt"), "temporary");
    await fs.writeFile(join(f.workspace, "project.txt"), "persistent");
    const remove = vi.spyOn(fs, "rm");
    if (exit === "normal") f.result();
    else if (exit === "non-zero close") f.children[0].emit("close", 1);
    else if (exit === "Stop") f.runner.stop(sessionId);
    else if (exit === "stopAll") f.runner.stopAll();
    else await vi.advanceTimersByTimeAsync(600_000);
    await f.done();
    if (exit !== "non-zero close") {
      expect(existsSync(directory)).toBe(true);
      expect(remove).not.toHaveBeenCalledWith(directory, expect.anything());
      if (exit !== "normal") expect(f.kill).toHaveBeenCalledWith(-f.children[0].pid!, "SIGKILL");
      f.children[0].emit("close", exit === "normal" ? 0 : null);
    }
    await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
    expect(remove).toHaveBeenCalledWith(directory, { recursive: true, force: true });
    expect(await fs.readFile(join(f.workspace, "project.txt"), "utf8")).toBe("persistent");
    expect(f.events.at(-1)).toMatchObject(
      exit === "non-zero close" || exit === "timeout"
        ? { type: "error", code: exit === "timeout" ? "timeout" : "failed" }
        : exit === "stopAll"
          ? { type: "error", code: "failed" }
          : { type: "done" },
    );
  },
);

it("keeps locked Claude scratch after an error with a pid until close", async () => {
  const f = await lockedClaudeFixture();
  await f.send();
  await f.spawned();
  const directory = scratchFromArgs(f.start.mock.calls[0][1]);
  const remove = vi.spyOn(fs, "rm");
  expect(f.children[0].pid).toBeDefined();
  f.children[0].emit("error", new Error("fake child error"));
  await f.done();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  expect(f.kill).toHaveBeenCalledWith(-f.children[0].pid!, "SIGKILL");
  expect(existsSync(directory)).toBe(true);
  expect(remove).not.toHaveBeenCalledWith(directory, expect.anything());
  f.children[0].emit("close", 1);
  await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
  expect(remove).toHaveBeenCalledWith(directory, { recursive: true, force: true });
});

it("gives a locked Claude tool-chain follow-up fresh scratch and cleans both children on close", async () => {
  const f = await lockedClaudeFixture();
  const path = join(root, "fixture.txt");
  await fs.writeFile(path, "Fixture result");
  f.agent.tools.custom = [
    { id: "read", name: "read", description: "Read fixture", type: "file", path },
  ];
  await f.runner.send(null, { agentId: f.agent.id, text: "Read the fixture" }, f.emit, {
    tools: true,
  });
  await f.spawned();
  const first = scratchFromArgs(f.start.mock.calls[0][1]);
  f.result('```loom-tool\n{"tool":"read"}\n```');
  await f.spawned(2);
  const second = scratchFromArgs(f.start.mock.calls[1][1]);
  expect(second).not.toBe(first);
  expect(existsSync(first)).toBe(true);
  expect(existsSync(second)).toBe(true);
  expect(f.start.mock.calls[1][1]).toContain("claude-thread");
  expect((f.children[1].stdin as PassThrough).read().toString()).toContain("Fixture result");
  f.children[0].emit("close", 0);
  await vi.waitFor(() => expect(existsSync(first)).toBe(false));
  expect(existsSync(second)).toBe(true);
  f.result();
  await f.done();
  expect(existsSync(second)).toBe(true);
  f.children[1].emit("close", 0);
  await vi.waitFor(() => expect(existsSync(second)).toBe(false));
  expect(f.events.at(-1)).toMatchObject({ type: "done" });
});

it.each(["throw", "error event"] as const)(
  "cleans locked Claude scratch when spawn fails with %s",
  async (failure) => {
    const f = await lockedClaudeFixture();
    if (failure === "throw")
      f.start.mockImplementation((_command, args) => {
        expect(existsSync(scratchFromArgs(args))).toBe(true);
        throw new Error("fake spawn failure");
      });
    await f.send();
    await f.spawned();
    const directory = scratchFromArgs(f.start.mock.calls[0][1]);
    if (failure === "error event") {
      expect(existsSync(directory)).toBe(true);
      Object.assign(f.children[0], { pid: undefined });
      f.children[0].emit("error", new Error("fake spawn failure"));
    }
    await f.done();
    await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
    expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
    if (failure === "error event") f.children[0].emit("close", -2);
  },
);

it("keeps a successful locked Claude turn successful when scratch cleanup fails", async () => {
  const f = await lockedClaudeFixture();
  await f.send();
  await f.spawned();
  const directory = scratchFromArgs(f.start.mock.calls[0][1]);
  const original = fs.rm;
  const remove = vi
    .spyOn(fs, "rm")
    .mockImplementation((path, options) =>
      path === directory
        ? Promise.reject(new Error("fake cleanup failure"))
        : original(path, options),
    );
  f.result("Saved in the project");
  f.children[0].emit("close", 0);
  await f.done();
  expect(remove).toHaveBeenCalledWith(directory, { recursive: true, force: true });
  expect(existsSync(directory)).toBe(true);
  expect(f.events.at(-1)).toMatchObject({
    type: "done",
    message: { text: "Saved in the project" },
  });
  expect(f.events.some((event) => event.type === "error")).toBe(false);
});

it.each([
  ["locked Linux Full Claude", "claude", "linux", "full", true, false, true],
  ["unlocked Full Claude", "claude", "linux", "full", false, false, false],
  ["macOS Full Claude", "claude", "darwin", "full", true, false, false],
  ["Allowed Claude", "claude", "linux", "allowed", true, false, false],
  ["read-only Claude", "claude", "linux", "none", true, false, false],
  ["Claude without tools", "claude", "linux", "full", true, true, false],
  ["Full Codex", "codex", "linux", "full", true, false, false],
  ["Full Gemini", "gemini", "linux", "full", true, false, false],
] as const)(
  "gates the scratch instructions for %s",
  async (_name, backend, platform, permission, locked, grading, expected) => {
    const f = await fixture(backend, platform);
    Object.assign(folderLock, {
      locked,
      bwrap: locked && platform === "linux" ? "/fake/bwrap" : undefined,
    });
    f.claude.env.HOME = f.claude.home;
    f.agent.tools.terminal.permission = permission;
    await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, { grading });
    await f.spawned();
    const args = f.start.mock.calls[0][1];
    const input = args.join(" ") + (f.children[0].stdin as PassThrough).read()?.toString();
    expect(input.includes(S.tools.lockedClaudeInstructions)).toBe(expected);
    const directory = expected ? scratchFromArgs(args) : undefined;
    expect(f.start.mock.calls[0][0] === "/fake/bwrap").toBe(expected);
    if (platform === "darwin") expect(args).toContain("--settings");
    if (!locked)
      expect(f.events).toContainEqual(
        expect.objectContaining({
          type: "message",
          message: expect.objectContaining({ text: FOLDER_LOCK_WARNING }),
        }),
      );
    if (backend === "claude") f.result();
    else if (backend === "codex") {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
      f.line({ type: "turn.completed" });
    } else {
      f.line({ type: "message", role: "assistant", content: "Answer", delta: true });
      f.line({ type: "result", status: "success" });
    }
    f.children[0].emit("close", 0);
    await f.done();
    if (directory) await vi.waitFor(() => expect(existsSync(directory)).toBe(false));
  },
);

it("saves before returning, uses exact restricted Claude args and shared PATH, writes JSON lines, streams and persists the final reply", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  expect((await f.sessions.get(sessionId)).messages[0].text).toBe("Hello");
  await f.spawned();
  expect(f.start.mock.calls[0]).toEqual([
    "/fake/bin/claude",
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--system-prompt",
      agentPrompt(f.agent),
      "--model",
      "model-id",
      "--restricted",
      "--safe-mode",
      "--strict-mcp-config",
      "--tools",
      "Read,Glob,Grep,Write,Edit",
      "--allowedTools",
      "Read,Glob,Grep,Write,Edit",
      "--permission-prompts",
      "none",
    ],
    {
      cwd: f.workspace,
      env: expect.objectContaining({ PATH: expect.stringContaining("/fake/bin"), KEEP: "kept" }),
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
    },
  ]);
  const args = f.start.mock.calls[0][1];
  for (const forbidden of ["--permission-mode", "--dangerously-skip-permissions", "--add-dir"])
    expect(args).not.toContain(forbidden);
  expect(f.start.mock.calls[0][2].env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  expect((f.children[0].stdin as PassThrough).read()?.toString()).toBe(
    JSON.stringify({ type: "user", message: { role: "user", content: "Hello" } }) + "\n",
  );
  f.line({ type: "unknown", session_id: "ignored-thread" });
  f.line({ type: "system", subtype: "init", session_id: "claude-thread" });
  f.delta("Hello ");
  f.delta("there");
  f.line({
    type: "assistant",
    message: { content: [{ type: "text", text: "Ignored duplicate" }] },
  });
  f.result("Final answer");
  await f.done();
  expect(f.events).toEqual([
    { sessionId, type: "started" },
    { sessionId, type: "delta", text: "Hello there" },
    {
      sessionId,
      type: "done",
      message: expect.objectContaining({ role: "agent", text: "Final answer" }),
    },
  ]);
  expect((await f.sessions.get(sessionId)).cliSessionId).toBe("claude-thread");
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Final answer");
});
it("spawns fresh Claude turns with resume and applies model, harness and token changes on the next message", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.result();
  await f.done();
  expect(f.start.mock.calls[0][1]).not.toContain("--resume");
  f.agent.backend.model = "next-model";
  f.agent.harness.does = "Next instructions";
  await f.claude.cli.saveToken(fakeToken);
  await f.send(sessionId, "Second");
  await f.spawned(2);
  expect(f.start.mock.calls[1][1].slice(-2)).toEqual(["--resume", "claude-thread"]);
  expect(f.start.mock.calls[1][1]).toContain("next-model");
  expect(f.start.mock.calls[1][1]).toContain(agentPrompt(f.agent));
  expect(f.start.mock.calls[1][2].env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken);
  expect((f.children[1].stdin as PassThrough).read()?.toString()).toContain('"content":"Second"');
  for (const child of f.children) expect(child.stdin?.writableEnded).toBe(true);
  f.result();
  await f.done(2);
  f.runner.stopAll();
  const runner = createSessionRunner({
    claudeCli: f.claude.cli,
    codexCli: f.codex.cli,
    geminiCli: f.gemini.cli,
    agents: f.agents,
    projects: f.projects,
    sessions: f.sessions,
    workspace: f.workspace,
    spawn: f.start,
    kill: f.kill,
  });
  runners.push(runner);
  await runner.send(sessionId, { agentId: "ada", text: "Restart" }, f.emit);
  await f.spawned(3);
  expect(f.start.mock.calls[2][1].slice(-2)).toEqual(["--resume", "claude-thread"]);
  f.result();
  await f.done(3);
});
it("uses the saved Claude token even when the CLI is signed out", async () => {
  const f = await fixture();
  await f.claude.cli.saveToken(fakeToken);
  vi.mocked(f.claude.cli.status).mockResolvedValue({
    installed: true,
    signedIn: false,
    tokenSaved: true,
  });
  await f.send();
  await f.spawned();
  expect(f.start.mock.calls[0][2].env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken);
  f.result();
  await f.done();
});
it("uses exact Codex first and resume arguments, TOML instructions, stdin prompts, and the last completed agent message", async () => {
  const f = await fixture("codex");
  f.agent.harness.does = 'Quotes " and \\ paths\nNew line\tTab\u0001';
  const { sessionId } = await f.send(null, "Private message");
  await f.spawned();
  const instructions = `developer_instructions=${tomlString(agentPrompt(f.agent))}`;
  expect(tomlString('a"\\\n\t\r\u0001\u007f')).toBe('"a\\"\\\\\\n\\t\\r\\u0001\\u007f"');
  expect(f.start.mock.calls[0][1]).toEqual([
    "exec",
    "--json",
    "--sandbox",
    "workspace-write",
    "-c",
    "sandbox_workspace_write.network_access=false",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-C",
    f.workspace,
    "-m",
    "model-id",
    "-c",
    instructions,
    "-",
  ]);
  expect(f.start.mock.calls[0][1].join(" ")).not.toContain("Private message");
  expect(f.start.mock.calls[0][2]).toMatchObject({
    cwd: f.workspace,
    detached: true,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });
  expect(f.start.mock.calls[0][2].env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  expect((f.children[0].stdin as PassThrough).read()?.toString()).toBe("Private message");
  f.line({ type: "thread.started", thread_id: "codex-thread" });
  f.line({ type: "turn.started" });
  f.line({ type: "item.updated", item: { type: "agent_message", text: "Not complete" } });
  f.line({ type: "item.completed", item: { type: "command_execution", text: "Ignored" } });
  f.line({ type: "item.completed", item: { type: "agent_message", text: "First" } });
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Last" } });
  f.line({ type: "turn.completed" });
  await f.done();
  expect((await f.sessions.get(sessionId)).cliSessionId).toBe("codex-thread");
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Last");
  expect(f.events.filter((event) => event.type === "delta")).toEqual([
    { sessionId, type: "delta", text: "Last", replace: true },
  ]);
  f.children[0].emit("close", 0);
  await f.send(sessionId, "Again");
  await f.spawned(2);
  expect(f.start.mock.calls[1][1]).toEqual([
    "exec",
    "resume",
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "-c",
    'sandbox_mode="workspace-write"',
    "-c",
    "sandbox_workspace_write.network_access=false",
    "-m",
    "model-id",
    "-c",
    instructions,
    "codex-thread",
    "-",
  ]);
  expect(f.start.mock.calls[1][2].cwd).toBe(f.workspace);
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Again" } });
  f.line({ type: "turn.completed" });
  await f.done(2);
});
it.each(["claude", "codex"] as const)(
  "%s checks availability and connection without spawning or saving an agent message",
  async (backend) => {
    const f = await fixture(backend);
    const cli = backend === "claude" ? f.claude.cli : f.codex.cli;
    vi.mocked(cli.status).mockResolvedValue({
      installed: false,
      signedIn: false,
      tokenSaved: false,
    });
    const one = await f.send();
    await f.done();
    expect(f.events.at(-1)).toEqual({
      sessionId: one.sessionId,
      type: "error",
      code: "notInstalled",
    });
    vi.mocked(cli.status).mockResolvedValue({
      installed: true,
      signedIn: false,
      tokenSaved: false,
    });
    const two = await f.send();
    await f.done(2);
    expect(f.events.at(-1)).toEqual({
      sessionId: two.sessionId,
      type: "error",
      code: "notConnected",
    });
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.sessions.get(one.sessionId)).messages).toHaveLength(1);
    expect((await f.sessions.get(two.sessionId)).messages).toHaveLength(1);
  },
);
it("rejects GPT without creating an unsupported saved session", async () => {
  const f = await fixture("gpt");
  expect(await f.runner.send(null, { agentId: "ada", text: "Hi" }, f.emit)).toEqual({
    error: "unsupported",
  });
  expect(f.events).toEqual([]);
  expect(await f.sessions.list()).toEqual([]);
  expect(f.start).not.toHaveBeenCalled();
});
it.each(["claude", "codex"] as const)(
  "%s rejects overlapping sends before appending another user message",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    await f.send(sessionId, "Concurrent");
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "busy" });
    expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
    if (backend === "claude") f.result();
    else {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
      f.line({ type: "turn.completed" });
    }
    await f.done(2);
  },
);
it.each(["claude", "codex"] as const)(
  "%s times out, kills the child, persists a partial reply, and allows a later turn",
  async (backend) => {
    const f = await fixture(backend);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "claude") f.delta();
    else f.line({ type: "item.completed", item: { type: "agent_message", text: "Part" } });
    await vi.advanceTimersByTimeAsync(600_000);
    await f.done();
    expect(f.kill).toHaveBeenCalledWith(-f.children[0].pid!, "SIGKILL");
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "timeout" });
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: "Part",
      failed: true,
    });
    await f.send(sessionId);
    await f.spawned(2);
    if (backend === "claude") f.result();
    else {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "OK" } });
      f.line({ type: "turn.completed" });
    }
    await f.done(2);
  },
);
it.each(["claude", "codex"] as const)(
  "%s skips malformed and overlong lines, handles UTF-8 chunks, and never returns raw failures",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    const stdout = f.children[0].stdout!;
    stdout.emit("data", Buffer.from("private raw output\nnull\n"));
    const overlong = JSON.stringify(
      backend === "claude"
        ? {
            type: "stream_event",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: "x".repeat(4 * 1024 * 1024) },
            },
          }
        : {
            type: "item.completed",
            item: { type: "agent_message", text: "x".repeat(4 * 1024 * 1024) },
          },
    );
    stdout.emit("data", Buffer.from(overlong.slice(0, 500_000)));
    stdout.emit("data", Buffer.from(overlong.slice(500_000) + "\n"));
    const event =
      backend === "claude"
        ? {
            type: "stream_event",
            event: { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } },
          }
        : { type: "item.completed", item: { type: "agent_message", text: "你好" } };
    const buffer = Buffer.from(JSON.stringify(event) + "\n");
    for (const byte of buffer) stdout.emit("data", Buffer.from([byte]));
    f.line(
      backend === "claude"
        ? { type: "result", subtype: "error", is_error: true, result: "private raw error" }
        : { type: "turn.failed", error: { message: "private raw error" } },
    );
    await f.done();
    const reason = S.sessions.errors.codexStopped("private raw error");
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: backend === "codex" ? reason : "你好",
      failed: true,
    });
    expect(f.events.at(-1)).toEqual({
      sessionId,
      type: "error",
      code: "failed",
      ...(backend === "codex" ? { reason } : {}),
    });
  },
);
it.each(["claude", "codex"] as const)(
  "%s caps agent output at 200,000 characters",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "claude") {
      f.delta("x".repeat(200_010));
      f.delta("extra");
      f.result("z".repeat(200_010));
    } else {
      f.line({
        type: "item.completed",
        item: { type: "agent_message", text: "z".repeat(200_010) },
      });
      f.line({ type: "turn.completed" });
    }
    await f.done();
    expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toHaveLength(200_000);
    expect(
      f.events
        .filter((event) => event.type === "delta")
        .every((event) => event.text.length <= 200_000),
    ).toBe(true);
  },
);
it.each(["directory", "empty", "unset", "deleted"])(
  "builds project context and uses the correct cwd for a %s localPath",
  async (kind) => {
    const f = await fixture();
    const directory = join(root, "project");
    await fs.mkdir(directory);
    const project: SavedProject = {
      id: "project",
      name: "App",
      type: "code",
      ...(kind === "unset" ? {} : { localPath: kind === "directory" ? directory : "" }),
      createdAt: new Date().toISOString(),
      additionalContext: "Context",
      agents: [],
      contextFiles: [],
    };
    f.projects.list.mockResolvedValue(kind === "deleted" ? [] : [project]);
    await f.send(null, "Hello", "project");
    await f.spawned();
    expect(f.start.mock.calls[0][2].cwd).toBe(kind === "directory" ? directory : f.workspace);
    expect(f.start.mock.calls[0][1][8]).toBe(
      agentPrompt(f.agent) + (kind === "deleted" ? "" : "\n\n" + projectContext(project)),
    );
    f.result();
    await f.done();
  },
);
it.each(
  (["claude", "codex", "gemini"] as const).flatMap((backend) =>
    ["missing", "file", "relative", "denied"].map((kind) => ({ backend, kind })),
  ),
)(
  "$backend stops before CLI checks or spawn for a $kind project folder and allows retry",
  async ({ backend, kind }) => {
    const f = await fixture(backend);
    f.agent.tools.terminal.permission = "allowed";
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    const localPath = kind === "relative" ? "relative" : join(root, kind);
    if (kind === "file") await fs.writeFile(localPath, "file");
    if (kind === "denied") {
      await fs.mkdir(localPath);
      const access = fs.access.bind(fs);
      vi.spyOn(fs, "access").mockImplementation(async (path, mode) => {
        if (path === localPath)
          throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
        return access(path, mode);
      });
    }
    const project: SavedProject = {
      id: "project",
      name: "App",
      type: "code",
      localPath,
      createdAt: f.agent.createdAt,
      additionalContext: "",
      agents: [],
      contextFiles: [],
    };
    f.projects.list.mockResolvedValue([project]);
    const status = vi.spyOn(
      backend === "claude" ? f.claude.cli : backend === "codex" ? f.codex.cli : f.gemini.cli,
      "status",
    );
    const { sessionId } = await f.send(null, "Reply HELLO", project.id);
    await f.done();
    expect(f.events).toEqual([
      { sessionId, type: "started" },
      { sessionId, type: "error", code: "projectFolderUnavailable" },
    ]);
    expect(status).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    expect(f.knowledge.search).not.toHaveBeenCalled();
    expect((await f.sessions.trace(sessionId))?.steps).toEqual([]);
    const saved = await new SessionFileStore(root).get(sessionId);
    expect(saved.messages).toEqual([
      expect.objectContaining({ role: "user", text: "Reply HELLO" }),
    ]);
    expect(saved.cliSessionId).toBeUndefined();
    expect(f.runner.busy()).toBe(false);
    project.localPath = root;
    await f.send(sessionId, "Try again", project.id);
    await f.spawned();
    expect(f.start.mock.calls[0][2].cwd).toBe(root);
    knowledgeReply(f);
    await f.done(2);
  },
);
it.each(["resolve", "reject"])(
  "stops while the project folder check is pending, even if it later %ss",
  async (outcome) => {
    const f = await fixture();
    f.agent.knowledgeBase = { folder: root };
    f.projects.list.mockResolvedValue([
      {
        id: "project",
        name: "App",
        type: "code",
        localPath: root,
        createdAt: f.agent.createdAt,
        additionalContext: "",
        agents: [],
        contextFiles: [],
      },
    ]);
    const pending = deferred<void>();
    const check = vi.spyOn(projectFolders, "checkProjectFolder").mockReturnValue(pending.promise);
    const { sessionId } = await f.send(null, "Hello", "project");
    expect(check).toHaveBeenCalledWith(root);
    expect(f.runner.busy()).toBe(true);
    f.runner.stop(sessionId);
    await f.done();
    expect(f.runner.busy()).toBe(false);
    expect(f.events.at(-1)).toMatchObject({ type: "done", message: { text: S.sessions.stopped } });
    expect((await f.sessions.trace(sessionId))?.end).toEqual({ reason: "cancelled" });
    const events = [...f.events];
    if (outcome === "resolve") pending.resolve();
    else pending.reject(new Error("Folder unavailable"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.events).toEqual(events);
    expect(f.claude.cli.status).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    expect(f.knowledge.search).not.toHaveBeenCalled();
  },
);
it.each(["stat", "access"] as const)(
  "fails with projectFolderUnavailable when the folder %s check times out",
  async (operation) => {
    const f = await fixture();
    const directory = join(root, "project");
    await fs.mkdir(directory);
    f.agent.knowledgeBase = { folder: root };
    f.projects.list.mockResolvedValue([
      {
        id: "project",
        name: "App",
        type: "code",
        localPath: directory,
        createdAt: f.agent.createdAt,
        additionalContext: "",
        agents: [],
        contextFiles: [],
      },
    ]);
    const entered = deferred<void>();
    if (operation === "stat") {
      const stat = fs.stat.bind(fs);
      vi.spyOn(fs, "stat").mockImplementation((path, options) => {
        if (path === directory) {
          entered.resolve();
          return new Promise<never>(() => {});
        }
        return stat(path, options);
      });
    } else {
      const access = fs.access.bind(fs);
      vi.spyOn(fs, "access").mockImplementation((path, mode) => {
        if (path === directory) {
          entered.resolve();
          return new Promise<never>(() => {});
        }
        return access(path, mode);
      });
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { sessionId } = await f.send(null, "Hello", "project");
    await entered.promise;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(f.runner.busy()).toBe(true);
    expect(f.events).toEqual([{ sessionId, type: "started" }]);
    await vi.advanceTimersByTimeAsync(1);
    await f.done();
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "projectFolderUnavailable" });
    expect(f.runner.busy()).toBe(false);
    expect(f.claude.cli.status).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    expect(f.knowledge.search).not.toHaveBeenCalled();
    expect((await f.sessions.trace(sessionId))?.steps).toEqual([]);
  },
);
it.each(["claude", "codex", "gemini"] as const)(
  "%s memory updates fail for an unavailable project without spawning or changing memory",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.memory.enabled = true;
    const store = new AgentFileStore(root, fakeKeychain(), root);
    await store.initialize();
    const saved = await store.save({ ...draft(), memory: f.agent.memory });
    f.agent.id = saved.id;
    await store.saveMemory(saved.id, "Remember this fact");
    f.agents.readMemory.mockImplementation(() => store.readMemory(f.agent.id));
    f.agents.appendMemory.mockImplementation((id, entry) => store.appendMemory(id, entry));
    const memoryPath = join(root, "agents", f.agent.id, "memory.md");
    const before = await fs.readFile(memoryPath);
    f.projects.list.mockResolvedValue([
      {
        id: "project",
        name: "App",
        type: "code",
        localPath: join(root, "missing"),
        createdAt: f.agent.createdAt,
        additionalContext: "",
        agents: [],
        contextFiles: [],
      },
    ]);
    const session = await f.sessions.create({
      agentId: f.agent.id,
      agentName: "Ada",
      agentBackend: backend,
      projectId: "project",
      text: "A fact to remember",
    });
    await f.sessions.setCliSessionId(session.id, "existing-thread");
    const status = vi.spyOn(
      backend === "claude" ? f.claude.cli : backend === "codex" ? f.codex.cli : f.gemini.cli,
      "status",
    );
    await expect(f.runner.updateMemory(session.id)).rejects.toMatchObject({
      code: "projectFolderUnavailable",
    });
    expect(status).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.agents.appendMemory).not.toHaveBeenCalled();
    expect(await fs.readFile(memoryPath)).toEqual(before);
    expect((await f.sessions.get(session.id)).messages).toEqual(session.messages);
    expect(f.runner.busy()).toBe(false);
  },
);
it.each(["claude", "codex", "gemini"] as const)(
  "%s rechecks the project folder before resuming an existing chat",
  async (backend) => {
    const f = await fixture(backend);
    const directory = join(root, "project");
    await fs.mkdir(directory);
    f.projects.list.mockResolvedValue([
      {
        id: "project",
        name: "App",
        type: "code",
        localPath: directory,
        createdAt: f.agent.createdAt,
        additionalContext: "",
        agents: [],
        contextFiles: [],
      },
    ]);
    const { sessionId } = await f.send(null, "Hello", "project");
    await f.spawned();
    knowledgeReply(f);
    await f.done();
    const before = await f.sessions.get(sessionId);
    await fs.rename(directory, directory + "-moved");
    await f.send(sessionId, "Run pwd", "project");
    await f.done(2);
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "projectFolderUnavailable" });
    expect(f.start).toHaveBeenCalledTimes(1);
    const after = await new SessionFileStore(root).get(sessionId);
    expect(after.cliSessionId).toBe(before.cliSessionId);
    expect(after.messages).toEqual([
      ...before.messages,
      expect.objectContaining({ role: "user", text: "Run pwd" }),
    ]);
    expect(f.runner.busy()).toBe(false);
  },
);
it("does not spawn if stopped while an availability check is pending", async () => {
  const f = await fixture();
  const check = deferred<{ installed: boolean; signedIn: boolean; tokenSaved: boolean }>();
  vi.mocked(f.claude.cli.status).mockReturnValue(check.promise);
  await f.send();
  f.runner.stopAll();
  check.resolve({ installed: true, signedIn: true, tokenSaved: false });
  await f.done();
  expect(f.start).not.toHaveBeenCalled();
});
it("stopAll kills completed Claude and active Codex process groups", async () => {
  const f = await fixture();
  await f.send();
  await f.spawned();
  f.result();
  await f.done();
  f.agent.backend = { id: "codex", model: "model-id" };
  await f.send();
  await f.spawned(2);
  f.runner.stopAll();
  await f.done(2);
  for (const child of f.children) expect(f.kill).toHaveBeenCalledWith(-child.pid!, "SIGKILL");
});
it("handles spawn errors without returning private output", async () => {
  const f = await fixture();
  f.start.mockImplementation(() => {
    throw new Error("private output");
  });
  await f.send();
  await f.done();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  expect(JSON.stringify(f.events)).not.toContain("private");
});
it("uses joined Claude deltas when the result has no text", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.delta("One ");
  f.delta("two");
  f.line({ type: "result", subtype: "success", is_error: false });
  await f.done();
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("One two");
});
it("handles a Codex error event with its reason", async () => {
  const f = await fixture("codex");
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({ type: "error", message: "private output" });
  await f.done();
  expect(f.events.at(-1)).toEqual({
    sessionId,
    type: "error",
    code: "failed",
    reason: S.sessions.errors.codexStopped("private output"),
  });
  expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
    text: S.sessions.errors.codexStopped("private output"),
    failed: true,
  });
});
it.each(["claude", "codex"] as const)(
  "%s drains the final stdout after exit before handling close",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    f.children[0].emit("exit", 0);
    if (backend === "claude") f.result("Drained");
    else {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Drained" } });
      f.line({ type: "turn.completed" });
    }
    f.children[0].emit("close", 0);
    await f.done();
    expect(f.events.at(-1)).toMatchObject({ type: "done" });
    expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Drained");
  },
);
it.each(["claude", "codex"] as const)(
  "%s saves partial output if the process closes without completing the turn",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "claude") f.delta();
    else f.line({ type: "item.completed", item: { type: "agent_message", text: "Part" } });
    f.children[0].emit("exit", 1);
    f.children[0].emit("close", 1);
    await f.done();
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: "Part",
      failed: true,
    });
  },
);
it("locks existing sessions during validation and reserves a slot for the reply", async () => {
  const f = await fixture();
  const saved = await f.sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "First",
  });
  const list = deferred<ReturnType<typeof savedAgent>[]>();
  f.agents.list.mockReturnValueOnce(list.promise);
  const pending = f.send(saved.id);
  await f.send(saved.id);
  expect(f.events.at(-1)).toMatchObject({ code: "busy" });
  list.resolve([f.agent]);
  await pending;
  await f.spawned();
  f.result();
  await f.done(2);
  const full = {
    ...(await f.sessions.get(saved.id)),
    messages: Array.from({ length: 999 }, (_, index) => ({
      id: `message-${index}`,
      role: "user",
      text: "Hello",
      createdAt: saved.createdAt,
    })),
  };
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(full));
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "invalid" });
  expect((await f.sessions.get(saved.id)).messages).toHaveLength(999);
});
it("does not let a caller switch a session's agent or project, or send to a deleted agent", async () => {
  const f = await fixture();
  const saved = await f.sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "First",
  });
  await expect(
    f.runner.send(saved.id, { agentId: "other", text: "Hi" }, f.emit),
  ).rejects.toMatchObject({ code: "invalid" });
  await expect(f.send(saved.id, "Hi", "other-project")).rejects.toMatchObject({ code: "invalid" });
  f.agents.list.mockResolvedValue([]);
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "invalid" });
  expect((await f.sessions.get(saved.id)).messages).toHaveLength(1);
  expect(f.start).not.toHaveBeenCalled();
});

it.each(["claude", "codex"] as const)(
  "%s flushes an unterminated final stdout line before close",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "codex")
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Final line" } });
    const final =
      backend === "claude"
        ? { type: "result", subtype: "success", result: "Final line", session_id: "thread" }
        : { type: "turn.completed" };
    f.children[0].stdout!.emit("data", Buffer.from(JSON.stringify(final)));
    f.children[0].stdout!.emit("end");
    f.children[0].emit("close", 0);
    await f.done();
    expect(f.events.at(-1)).toMatchObject({ type: "done" });
    expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Final line");
  },
);
it.each(["claude", "codex"] as const)("%s accepts a complete 4 MB line", async (backend) => {
  const f = await fixture(backend);
  await f.send();
  await f.spawned();
  const value =
    backend === "claude"
      ? { type: "result", subtype: "success", result: "Large line", padding: "" }
      : {
          type: "item.completed",
          item: { type: "agent_message", text: "Large line" },
          padding: "",
        };
  value.padding = "x".repeat(4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(value)));
  f.line(value);
  if (backend === "codex") f.line({ type: "turn.completed" });
  await f.done();
  expect(f.events.at(-1)).toMatchObject({ type: "done", message: { text: "Large line" } });
});
it.each(["claude", "codex"] as const)(
  "%s kills the process group on stream failure",
  async (backend) => {
    const f = await fixture(backend);
    await f.send();
    await f.spawned();
    f.children[0].stdin!.emit("error", new Error("private output"));
    await f.done();
    expect(f.kill).toHaveBeenCalledExactlyOnceWith(-f.children[0].pid!, "SIGKILL");
    expect(f.children[0].kill).not.toHaveBeenCalled();
    expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  },
);
it.each(["missing pid", "group error", "Windows"])(
  "falls back to child SIGKILL with %s",
  async (condition) => {
    const f = await fixture("claude", condition === "Windows" ? "win32" : "linux");
    await f.send();
    await f.spawned();
    if (condition === "missing pid") Object.assign(f.children[0], { pid: undefined });
    if (condition === "group error")
      f.kill.mockImplementation(() => {
        throw new Error("gone");
      });
    f.runner.stopAll();
    await f.done();
    expect(f.start.mock.calls[0][2].detached).toBe(condition !== "Windows");
    expect(f.children[0].kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    if (condition === "group error")
      expect(f.kill).toHaveBeenCalledWith(-f.children[0].pid!, "SIGKILL");
    else expect(f.kill).not.toHaveBeenCalled();
  },
);
it.each(["claude", "codex"] as const)(
  "%s saves a new CLI ID with the reply in one write",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    const write = vi.spyOn(fs, "writeFile");
    const append = vi.spyOn(f.sessions, "appendMessage");
    const idWrite = vi.spyOn(f.sessions, "setCliSessionId");
    f.line(
      backend === "claude"
        ? { type: "system", subtype: "init", session_id: "new-thread" }
        : { type: "thread.started", thread_id: "new-thread" },
    );
    expect(write).not.toHaveBeenCalled();
    if (backend === "claude")
      f.line({ type: "result", subtype: "success", result: "Answer", session_id: "new-thread" });
    else {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
      f.line({ type: "turn.completed" });
    }
    await f.done();
    expect(append).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      expect.objectContaining({ text: "Answer" }),
      "new-thread",
      undefined,
    );
    expect(write.mock.calls.filter((call) => String(call[1]).includes('"messages":'))).toHaveLength(
      1,
    );
    expect(idWrite).not.toHaveBeenCalled();
    expect((await f.sessions.get(sessionId)).cliSessionId).toBe("new-thread");
  },
);
it.each(["claude", "codex"] as const)(
  "%s preserves a new CLI ID on an empty failed turn and skips unchanged IDs",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    const idWrite = vi.spyOn(f.sessions, "setCliSessionId");
    const initialized =
      backend === "claude"
        ? { type: "system", subtype: "init", session_id: "new-thread" }
        : { type: "thread.started", thread_id: "new-thread" };
    const failed =
      backend === "claude" ? { type: "result", subtype: "error" } : { type: "turn.failed" };
    f.line(initialized);
    f.line(failed);
    await f.done();
    expect(idWrite).toHaveBeenCalledExactlyOnceWith(sessionId, "new-thread", undefined);
    expect((await f.sessions.get(sessionId)).cliSessionId).toBe("new-thread");
    expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
    await f.send(sessionId);
    await f.spawned(2);
    f.line(initialized);
    f.line(failed);
    await f.done(2);
    expect(idWrite).toHaveBeenCalledOnce();
  },
);
it("looks up the agent once per message and builds project context while CLI status is pending", async () => {
  const f = await fixture();
  const check = deferred<{ installed: boolean; signedIn: boolean; tokenSaved: boolean }>();
  vi.mocked(f.claude.cli.status).mockReturnValueOnce(check.promise);
  await f.send(null, "Hello", "project");
  await vi.waitFor(() => expect(f.projects.list).toHaveBeenCalledOnce());
  expect(f.agents.list).toHaveBeenCalledOnce();
  expect(f.start).not.toHaveBeenCalled();
  check.resolve({ installed: true, signedIn: true, tokenSaved: false });
  await f.spawned();
  f.result();
  await f.done();
  expect(f.agents.list).toHaveBeenCalledOnce();
});
it.each(["done", "error"] as const)(
  "batches Claude deltas every 50 ms and flushes before %s",
  async (terminal) => {
    const f = await fixture();
    await f.send();
    await f.spawned();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const deltas = () => f.events.filter((event) => event.type === "delta");
    f.delta("One");
    f.delta(" two");
    await vi.advanceTimersByTimeAsync(49);
    expect(deltas()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(deltas().map((event) => event.text)).toEqual(["One two"]);
    f.delta(" three");
    await vi.advanceTimersByTimeAsync(25);
    f.delta(" four");
    await vi.advanceTimersByTimeAsync(24);
    expect(deltas()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(deltas().map((event) => event.text)).toEqual(["One two", " three four"]);
    f.delta(" five");
    if (terminal === "done") f.result();
    else f.line({ type: "result", subtype: "error" });
    await f.done();
    expect(f.events.slice(-2).map((event) => event.type)).toEqual(["delta", terminal]);
    expect(deltas().at(-1)?.text).toBe(" five");
    await vi.advanceTimersByTimeAsync(100);
    expect(deltas()).toHaveLength(3);
  },
);
it("batches independently per session and preserves Codex replacement deltas", async () => {
  const f = await fixture("codex");
  const first = await f.send();
  await f.spawned();
  const second = await f.send();
  await f.spawned(2);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  f.line({ type: "item.completed", item: { type: "agent_message", text: "First version" } }, 0);
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Second session" } }, 1);
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Replacement" } }, 0);
  await vi.advanceTimersByTimeAsync(50);
  expect(f.events.filter((event) => event.type === "delta")).toEqual([
    { sessionId: first.sessionId, type: "delta", text: "Replacement", replace: true },
    { sessionId: second.sessionId, type: "delta", text: "Second session", replace: true },
  ]);
  f.line({ type: "turn.completed" }, 0);
  f.line({ type: "turn.completed" }, 1);
  await f.done(2);
});

it("stays busy from request setup through final persistence while any turn is active", async () => {
  const f = await fixture();
  const pending = deferred<ReturnType<typeof savedAgent>[]>();
  f.agents.list.mockReturnValueOnce(pending.promise);
  expect(f.runner.busy()).toBe(false);
  const sending = f.send();
  expect(f.runner.busy()).toBe(true);
  pending.resolve([f.agent]);
  await sending;
  await f.spawned();
  await f.send();
  await f.spawned(2);
  const write = deferred();
  const append = f.sessions.appendMessage.bind(f.sessions);
  vi.spyOn(f.sessions, "appendMessage").mockImplementationOnce(async (...args) => {
    await write.promise;
    return append(...args);
  });
  f.line({ type: "result", subtype: "success", result: "Answer", is_error: false }, 0);
  expect(f.runner.busy()).toBe(true);
  write.resolve();
  await f.done();
  expect(f.runner.busy()).toBe(true);
  f.result();
  await f.done(2);
  expect(f.runner.busy()).toBe(false);
});

it.each(["claude", "codex"] as const)(
  "%s injects project then agent files through first-turn stdin and resumes with only user text",
  async (backend) => {
    const f = await fixture(backend);
    const projectPaths = [join(root, "project-one.md"), join(root, "project-two.md")];
    const agentPath = join(root, "agent.md");
    const paths = [...projectPaths, agentPath];
    const contents = ["Project one", "Project two", "Agent instructions"];
    await Promise.all(paths.map((path, i) => fs.writeFile(path, contents[i])));
    f.agent.contextFiles = [agentPath];
    const project: SavedProject = {
      id: "project",
      name: "Project",
      type: "other",
      createdAt: f.agent.createdAt,
      additionalContext: "Project system context",
      agents: [],
      contextFiles: projectPaths,
    };
    f.projects.list.mockResolvedValue([project]);
    const text = "  My own question\nSecond line  ";
    const { sessionId } = await f.send(null, text, project.id);
    await f.spawned();
    const input = (index: number) => {
      const raw = (f.children[index].stdin as PassThrough).read()!.toString();
      return backend === "claude" ? JSON.parse(raw).message.content : raw;
    };
    const expected =
      paths
        .map((path, i) => `<context_file path="${path}">\n${contents[i]}\n</context_file>`)
        .join("\n\n") +
      "\n\n" +
      text;
    expect(input(0)).toBe(expected);
    const prompt = agentPrompt(f.agent) + "\n\n" + projectContext(project);
    expect(f.start.mock.calls[0][1]).toContain(
      backend === "claude" ? prompt : `developer_instructions=${tomlString(prompt)}`,
    );
    expect(f.start.mock.calls[0][1].join(" ")).not.toContain("<context_file");
    expect((await f.sessions.get(sessionId)).messages).toMatchObject([{ role: "user", text }]);
    const finish = () => {
      if (backend === "claude") f.result();
      else {
        f.line({ type: "thread.started", thread_id: "codex-thread" });
        f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
        f.line({ type: "turn.completed" });
      }
    };
    finish();
    await f.done();
    await Promise.all(paths.map((path) => fs.unlink(path)));
    const stat = vi.spyOn(fs, "stat");
    await f.send(sessionId, "Follow-up", project.id);
    await f.spawned(2);
    expect(input(1)).toBe("Follow-up");
    expect(stat.mock.calls.some(([path]) => paths.includes(String(path)))).toBe(false);
    finish();
    await f.done(2);
    const saved = await f.sessions.get(sessionId);
    expect(
      saved.messages.filter((message) => message.role === "user").map((message) => message.text),
    ).toEqual([text, "Follow-up"]);
    expect(saved.messages.some((message) => message.role === "notice")).toBe(false);
  },
);

it("saves notices before the user message and never sends them to the CLI", async () => {
  const f = await fixture();
  const missing = join(root, "missing");
  f.agent.contextFiles = [missing];
  const { sessionId } = await f.send(null, "User question");
  await f.spawned();
  expect(
    (await f.sessions.get(sessionId)).messages.map(({ role, text }) => ({ role, text })),
  ).toEqual([
    { role: "notice", text: S.contextFiles.skippedMissing(missing) },
    { role: "user", text: "User question" },
  ]);
  const raw = (f.children[0].stdin as PassThrough).read()!.toString();
  expect(JSON.parse(raw).message.content).toBe("User question");
  f.result();
  await f.done();
  expect((await new SessionFileStore(root).get(sessionId)).messages.at(-1)).toMatchObject({
    role: "agent",
    text: "Answer",
  });
});

it("saves each missing-file notice once across three attempts with an unconnected CLI", async () => {
  const f = await fixture();
  f.agent.contextFiles = [join(root, "missing-one"), join(root, "missing-two")];
  vi.mocked(f.claude.cli.status).mockResolvedValue({
    installed: true,
    signedIn: false,
    tokenSaved: false,
  });
  const { sessionId } = await f.send();
  await f.done();
  await f.send(sessionId, "Again");
  await f.done(2);
  await f.send(sessionId, "Third try");
  await f.done(3);
  const saved = await f.sessions.get(sessionId);
  expect(saved.cliSessionId).toBeUndefined();
  expect(
    saved.messages.filter((message) => message.role === "notice").map((message) => message.text),
  ).toEqual(f.agent.contextFiles.map(S.contextFiles.skippedMissing));
  expect(
    saved.messages.filter((message) => message.role === "user").map((message) => message.text),
  ).toEqual(["Hello", "Again", "Third try"]);
  expect(f.start).not.toHaveBeenCalled();
});

it("reloads files on a retry without a CLI id and bounds notices for very long paths", async () => {
  const f = await fixture();
  const path = join(root, "later.md");
  f.agent.contextFiles = [path, join(root, "a".repeat(3000))];
  const { sessionId } = await f.send();
  await f.spawned();
  expect(
    (await f.sessions.get(sessionId)).messages
      .slice(0, 2)
      .every((message) => message.role === "notice" && message.text.length <= 1000),
  ).toBe(true);
  f.line({ type: "result", subtype: "error" });
  await f.done();
  await fs.writeFile(path, "Now available");
  await f.send(sessionId, "Try again");
  await f.spawned(2);
  const input = JSON.parse((f.children[1].stdin as PassThrough).read()!.toString()).message.content;
  expect(input).toBe(`<context_file path="${path}">\nNow available\n</context_file>\n\nTry again`);
  expect(input).not.toContain("Skipped");
  f.result();
  await f.done(2);
});

it("reserves room for partial text and a stop notice at the message limit", async () => {
  const f = await fixture();
  const saved = await f.sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "First",
  });
  const messages = Array.from({ length: MAX_SESSION_MESSAGES - 3 }, (_, i) => ({
    ...saved.messages[0],
    id: `message-${i}`,
    role: "notice" as const,
    text: "Notice",
  }));
  const file = join(root, "sessions", saved.id, "session.json");
  await fs.writeFile(file, JSON.stringify({ ...saved, messages }));
  f.agent.contextFiles = [join(root, "missing-one"), join(root, "missing-two")];
  await f.send(saved.id);
  await f.spawned();
  const pending = await f.sessions.get(saved.id);
  expect(pending.messages).toEqual([
    ...messages,
    expect.objectContaining({ role: "user", text: "Hello" }),
  ]);
  expect(sessionAtLimit(pending, 1)).toBe(true);
  f.delta("Partial at the limit");
  f.runner.stop(saved.id);
  await f.done();
  const stopped = await f.sessions.get(saved.id);
  expect(stopped.messages).toHaveLength(MAX_SESSION_MESSAGES);
  expect(stopped.messages.slice(-2)).toEqual([
    expect.objectContaining({ role: "agent", text: "Partial at the limit" }),
    expect.objectContaining({ role: "notice", text: S.sessions.stopped }),
  ]);
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "invalid" });
});

it("runs and resumes Gemini through fake spawns, saves its init ID, and sends instructions only in the first stdin", async () => {
  const f = await fixture("gemini");
  f.agent.backend.model = "gemini-3.8-flash";
  const cliId = "38fe339a-c008-467b-9055-665f770c3f04";
  const { sessionId } = await f.send(null, "First question");
  await f.spawned();
  const args = [
    "--output-format",
    "stream-json",
    "--approval-mode",
    "plan",
    "--extensions",
    "none",
    "--model",
    "gemini-3.8-flash",
  ];
  expect(f.start.mock.calls[0]).toEqual([
    "/fake/bin/gemini",
    args,
    {
      cwd: f.workspace,
      detached: true,
      shell: false,
      stdio: ["pipe", "pipe", "ignore"],
      env: expect.objectContaining({
        GEMINI_API_KEY: "test-key-123",
        GEMINI_CLI_HOME: f.gemini.cliHome,
        GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(f.gemini.cliHome, "loom-system-settings.json"),
        GEMINI_CLI_TRUST_WORKSPACE: "false",
      }),
    },
  ]);
  expect((f.children[0].stdin as PassThrough).read()?.toString()).toBe(
    `<agent_instructions>\n${agentPrompt(f.agent)}\n</agent_instructions>\n\nFirst question`,
  );
  f.children[0].stdout!.emit("data", "malformed JSON\nnull\n");
  f.line({ type: "init", session_id: cliId });
  f.line({ type: "message", role: "user", content: "Ignored" });
  f.line({ type: "tool_use" });
  f.line({ type: "tool_result" });
  f.line({ type: "error", severity: "error", message: "Non-fatal fixture error" });
  f.line({ type: "message", role: "assistant", content: "Hello ", delta: true });
  f.line({ type: "message", role: "assistant", content: "there", delta: true });
  f.line({ type: "message", role: "assistant", content: "Hello there" });
  f.line({ type: "result", status: "success" });
  await f.done();
  f.children[0].emit("close", 0);
  expect(f.events).toEqual([
    { sessionId, type: "started" },
    { sessionId, type: "delta", text: "Hello there", replace: true },
    {
      sessionId,
      type: "done",
      message: expect.objectContaining({ role: "agent", text: "Hello there" }),
    },
  ]);
  expect(await f.sessions.get(sessionId)).toMatchObject({
    agentBackend: "gemini",
    cliSessionId: cliId,
    messages: [
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "agent", text: "Hello there" }),
    ],
  });
  expect(JSON.stringify(f.events)).not.toContain("test-key-123");
  await f.send(sessionId, "Next question");
  await f.spawned(2);
  expect(f.start.mock.calls[1][1]).toEqual([...args, "--resume", cliId]);
  expect((f.children[1].stdin as PassThrough).read()?.toString()).toBe("Next question");
  expect(f.gemini.keychain.get).toHaveBeenCalledTimes(4);
  f.line({ type: "message", role: "assistant", content: "Resumed" });
  f.line({ type: "result", status: "success" });
  await f.done(2);
  const reopened = new SessionFileStore(root);
  await reopened.initialize();
  expect((await reopened.get(sessionId)).cliSessionId).toBe(cliId);
  expect((await reopened.get(sessionId)).messages.at(-1)?.text).toBe("Resumed");
});

it.each(["notInstalled", "notConnected", "removed", "unavailable"])(
  "does not spawn Gemini when %s",
  async (state) => {
    const f = await fixture("gemini");
    if (state === "notInstalled") f.gemini.onPath.mockReturnValue(undefined);
    if (state === "notConnected") await f.gemini.key.remove();
    if (state === "unavailable") f.gemini.keychain.available.mockResolvedValue(false);
    if (state === "removed") {
      const status = f.gemini.cli.status.bind(f.gemini.cli);
      vi.spyOn(f.gemini.cli, "status").mockImplementation(async () => {
        const result = await status();
        await f.gemini.key.remove();
        return result;
      });
    }
    const { sessionId } = await f.send();
    await f.done();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.events.at(-1)).toEqual({
      sessionId,
      type: "error",
      code: state === "notInstalled" ? state : "notConnected",
    });
    expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
  },
);

it.each(["settings", "keychain"])(
  "reports a generic Gemini failure without spawning after a %s error",
  async (kind) => {
    const f = await fixture("gemini");
    if (kind === "settings") await fs.writeFile(f.gemini.cliHome, "blocked");
    else f.gemini.keychain.get.mockRejectedValue(new Error("private test-key-123"));
    const { sessionId } = await f.send();
    await f.done();
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
    expect(JSON.stringify(f.events)).not.toContain("test-key-123");
    expect(f.start).not.toHaveBeenCalled();
  },
);

it.each([0, 1, 42, 53])(
  "fails Gemini exit %s without a final result, retaining a partial reply",
  async (code) => {
    const f = await fixture("gemini");
    const { sessionId } = await f.send();
    await f.spawned();
    f.line({ type: "message", role: "assistant", content: "Partial" });
    f.children[0].emit("close", code);
    await f.done();
    expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: "Partial",
      failed: true,
    });
  },
);

it("fails a Gemini error result even when the process later exits successfully", async () => {
  const f = await fixture("gemini");
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({ type: "result", status: "error", message: "private fixture failure" });
  f.children[0].emit("close", 0);
  await f.done();
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
});

it("applies a timeout override only to that call and leaves the manual default at ten minutes", async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const scheduled = await f.runner.send(null, { agentId: "ada", text: "Scheduled" }, f.emit, {
    timeoutMs: 900_000,
    title: "Scheduled title",
  });
  const manual = await f.send();
  await f.spawned(2);
  await vi.advanceTimersByTimeAsync(599_000);
  expect(f.events.filter((event) => event.type === "error")).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  await f.done();
  expect(f.events.at(-1)).toMatchObject({
    sessionId: manual.sessionId,
    type: "error",
    code: "timeout",
  });
  await vi.advanceTimersByTimeAsync(299_000);
  expect(f.events.filter((event) => event.type === "error")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  await f.done(2);
  expect(f.events.at(-1)).toMatchObject({ ...scheduled, type: "error", code: "timeout" });
  if (!("sessionId" in scheduled)) throw new Error("Expected session");
  expect((await f.sessions.get(scheduled.sessionId)).title).toBe("Scheduled title");
  expect((await f.sessions.get(manual.sessionId)).title).toBe("Hello");
});

it.each([
  ["claude", "claude-sonnet-5-5", 0.000094],
  ["codex", "gpt-6.2-sol", 0.000094],
  ["gemini", "gemini-3.8-flash", 0.000071],
] as const)(
  "persists %s usage with the configured model through fake result lines",
  async (backend, model, estimatedCost) => {
    const f = await fixture(backend);
    f.agent.backend.model = model;
    const { sessionId } = await f.send();
    await f.spawned();
    f.agent.backend.model = "changed-after-spawn";
    if (backend === "claude")
      f.line({
        type: "result",
        subtype: "success",
        result: "Answer",
        total_cost_usd: 999,
        usage: { input_tokens: 12, output_tokens: 7 },
      });
    if (backend === "codex") {
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
      f.line({
        type: "turn.completed",
        usage: { input_tokens: 12, cached_input_tokens: 5, output_tokens: 7 },
      });
    }
    if (backend === "gemini") {
      f.line({ type: "message", role: "assistant", content: "Answer" });
      f.line({ type: "result", status: "success", stats: { input_tokens: 12, output_tokens: 7 } });
    }
    await f.done();
    expect((await new SessionFileStore(root).get(sessionId)).usage).toEqual({
      tokensIn: 12,
      tokensOut: 7,
      model,
      ...(estimatedCost === undefined ? {} : { estimatedCost }),
    });
    expect(f.events.at(-1)?.type).toBe("done");
    expect(f.events).not.toContainEqual(expect.objectContaining({ type: "usage" }));
  },
);

it.each(["claude", "gemini"] as const)(
  "%s uses a single reported model and falls back for multiple or absent models",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.backend.model = backend === "claude" ? "claude-sonnet-5-5" : "gemini-3.8-flash";
    let sessionId: string | null = null;
    const cases = [
      { models: { "reported-model": {} }, expected: "reported-model" },
      { models: { one: {}, two: {} }, expected: f.agent.backend.model },
      { models: undefined, expected: f.agent.backend.model },
    ];
    for (const [index, { models, expected }] of cases.entries()) {
      ({ sessionId } = await f.send(sessionId));
      await f.spawned(index + 1);
      if (backend === "claude")
        f.line({
          type: "result",
          subtype: "success",
          result: "Answer",
          usage: { input_tokens: 12, output_tokens: 7 },
          modelUsage: models,
        });
      else {
        f.line({ type: "message", role: "assistant", content: "Answer" });
        f.line({
          type: "result",
          status: "success",
          stats: { input_tokens: 12, output_tokens: 7, models },
        });
      }
      await f.done(index + 1);
      expect((await f.sessions.get(sessionId)).usage).toEqual({
        tokensIn: 12 * (index + 1),
        tokensOut: 7 * (index + 1),
        model: expected,
      });
    }
  },
);

for (const backend of ["claude", "gemini"] as const) {
  it.each(["", "   ", "m".repeat(300), "model\nname", "claude-sonnet-5-5\t"])(
    `${backend} preserves usage with an invalid reported model %#`,
    async (reported) => {
      const f = await fixture(backend);
      const model = backend === "claude" ? "claude-sonnet-5-5" : "gemini-3.8-flash";
      f.agent.backend.model = model;
      const { sessionId } = await f.send();
      await f.spawned();
      f.agent.backend.model = "changed-after-spawn";
      const models = { [reported]: {} };
      if (backend === "claude")
        f.line({
          type: "result",
          subtype: "success",
          result: "Answer",
          usage: { input_tokens: 12, output_tokens: 7 },
          modelUsage: models,
        });
      else {
        f.line({ type: "message", role: "assistant", content: "Answer" });
        f.line({
          type: "result",
          status: "success",
          stats: { input_tokens: 12, output_tokens: 7, models },
        });
      }
      await f.done();
      expect((await new SessionFileStore(root).get(sessionId)).usage).toEqual({
        tokensIn: 12,
        tokensOut: 7,
        model,
        estimatedCost: backend === "claude" ? 0.000094 : 0.000071,
      });
      expect(f.events.at(-1)?.type).toBe("done");
    },
  );
}

it("stores and prices a trimmed reported model", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "result",
    subtype: "success",
    result: "Answer",
    usage: { input_tokens: 12, output_tokens: 7 },
    modelUsage: { "claude-sonnet-5-5 ": {} },
  });
  await f.done();
  expect(
    JSON.parse(await fs.readFile(join(root, "sessions", sessionId, "session.json"), "utf8")).usage,
  ).toEqual({ tokensIn: 12, tokensOut: 7, model: "claude-sonnet-5-5", estimatedCost: 0.000094 });
});

it("does not record Gemini usage from only input/output aliases", async () => {
  const f = await fixture("gemini");
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({ type: "message", role: "assistant", content: "Answer" });
  f.line({ type: "result", status: "success", stats: { input: 12, output: 7 } });
  await f.done();
  expect(await new SessionFileStore(root).get(sessionId)).not.toHaveProperty("usage");
  expect(f.events.at(-1)?.type).toBe("done");
});

it("writes the reply, CLI ID, and usage together in one session.json write", async () => {
  const f = await fixture();
  f.agent.backend.model = "claude-sonnet-5-5";
  const { sessionId } = await f.send();
  await f.spawned();
  const write = vi.spyOn(fs, "writeFile");
  const record = vi.spyOn(f.sessions, "recordUsage");
  f.line({
    type: "result",
    subtype: "success",
    result: "Answer",
    session_id: "new-thread",
    usage: { input_tokens: 12, output_tokens: 7 },
  });
  await f.done();
  expect(write.mock.calls.filter((call) => String(call[1]).includes('"messages":'))).toHaveLength(
    1,
  );
  const sessionWrite = write.mock.calls.find((call) => String(call[1]).includes('"messages":'))!;
  expect(await fs.readFile(join(root, "sessions", sessionId, "session.json"), "utf8")).toBe(
    sessionWrite[1],
  );
  expect(JSON.parse(sessionWrite[1] as string)).toMatchObject({
    cliSessionId: "new-thread",
    messages: [
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ role: "agent", text: "Answer" }),
    ],
    usage: { tokensIn: 12, tokensOut: 7, model: "claude-sonnet-5-5", estimatedCost: 0.000094 },
  });
  expect(record).not.toHaveBeenCalled();
  expect(f.events.at(-1)?.type).toBe("done");
});

it("writes usage with a new CLI ID once when there is no reply", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  const write = vi.spyOn(fs, "writeFile");
  const record = vi.spyOn(f.sessions, "recordUsage");
  f.line({
    type: "result",
    subtype: "error",
    session_id: "new-thread",
    usage: { input_tokens: 12, output_tokens: 7 },
  });
  await f.done();
  expect(write.mock.calls.filter((call) => String(call[1]).includes('"messages":'))).toHaveLength(
    1,
  );
  expect(record).not.toHaveBeenCalled();
  expect(await f.sessions.get(sessionId)).toMatchObject({
    cliSessionId: "new-thread",
    usage: { tokensIn: 12, tokensOut: 7, model: "model-id" },
  });
  expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
});

it("preserves retired CLI-reported models across turns, counts caches, and prices a date suffix", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "result",
    subtype: "success",
    result: "First",
    usage: {
      input_tokens: 10,
      output_tokens: 7,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 5,
    },
    modelUsage: { "claude-sonnet-4-20250514": {} },
  });
  await f.done();
  expect((await f.sessions.get(sessionId)).usage).toEqual({
    tokensIn: 20,
    tokensOut: 7,
    model: "claude-sonnet-4-20250514",
    estimatedCost: 0.000165,
  });
  await f.send(sessionId, "Second");
  await f.spawned(2);
  f.line({
    type: "result",
    subtype: "success",
    result: "Second",
    usage: { input_tokens: 3, output_tokens: 2 },
    modelUsage: { "claude-opus-4": {} },
  });
  await f.done(2);
  expect((await new SessionFileStore(root).get(sessionId)).usage).toEqual({
    tokensIn: 23,
    tokensOut: 9,
    model: "claude-opus-4",
    estimatedCost: 0.00036,
  });
});

it("rounds stored costs after each turn and only applies a changed rate to subsequent turns", async () => {
  const f = await fixture("codex");
  f.agent.backend.model = "gpt-6.2-sol";
  const rate = SESSION_MODEL_PRICING["gpt-6.2-sol"];
  const original = rate.input;
  rate.input = 0.00125;
  const finish = () => {
    f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
    f.line({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 0 } });
  };
  try {
    const { sessionId } = await f.send();
    await f.spawned();
    finish();
    await f.done();
    expect((await f.sessions.get(sessionId)).usage?.estimatedCost).toBe(0.000001);
    await f.send(sessionId);
    await f.spawned(2);
    finish();
    await f.done(2);
    expect((await f.sessions.get(sessionId)).usage?.estimatedCost).toBe(0.000002);
    rate.input = 1;
    expect((await new SessionFileStore(root).get(sessionId)).usage?.estimatedCost).toBe(0.000002);
    await f.send(sessionId);
    await f.spawned(3);
    const pending = deferred();
    const append = f.sessions.appendMessage.bind(f.sessions);
    vi.spyOn(f.sessions, "appendMessage").mockImplementationOnce(async (...args) => {
      await pending.promise;
      return append(...args);
    });
    finish();
    rate.input = 2;
    pending.resolve();
    await f.done(3);
    expect((await f.sessions.get(sessionId)).usage).toEqual({
      tokensIn: 3,
      tokensOut: 0,
      model: "gpt-6.2-sol",
      estimatedCost: 0.001002,
    });
  } finally {
    rate.input = original;
  }
});

it.each([true, false])(
  "keeps cost absent after an unknown model even on later known turns, unknown first=%s",
  async (unknownFirst) => {
    const f = await fixture();
    const models = unknownFirst
      ? ["unknown-model", "claude-sonnet-5-5"]
      : ["claude-sonnet-5-5", "unknown-model", "claude-opus-5-5"];
    let sessionId: string | null = null;
    for (const [index, model] of models.entries()) {
      f.agent.backend.model = model;
      ({ sessionId } = await f.send(sessionId));
      await f.spawned(index + 1);
      f.line({
        type: "result",
        subtype: "success",
        result: "Answer",
        usage: { input_tokens: 1000, output_tokens: 1000 },
      });
      await f.done(index + 1);
      const usage = (await new SessionFileStore(root).get(sessionId)).usage;
      expect(usage).toEqual({
        tokensIn: 1000 * (index + 1),
        tokensOut: 1000 * (index + 1),
        model,
        ...(!unknownFirst && index === 0 ? { estimatedCost: 0.012 } : {}),
      });
    }
  },
);

it("never writes placeholder usage and leaves existing totals and model unchanged on missing or bad usage", async () => {
  const f = await fixture();
  f.agent.backend.model = "claude-sonnet-5-5";
  const { sessionId } = await f.send();
  await f.spawned();
  f.result();
  await f.done();
  expect(await f.sessions.get(sessionId)).not.toHaveProperty("usage");
  await f.send(sessionId);
  await f.spawned(2);
  f.line({
    type: "result",
    subtype: "success",
    result: "Answer",
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  await f.done(2);
  const original = (await f.sessions.get(sessionId)).usage;
  for (const [index, usage] of [
    undefined,
    { input_tokens: -1, output_tokens: 5 },
    { input_tokens: 10, output_tokens: "5" },
  ].entries()) {
    await f.send(sessionId);
    await f.spawned(index + 3);
    f.line({
      type: "result",
      subtype: "success",
      result: "Answer",
      usage,
      modelUsage: { "ignored-model": {} },
    });
    await f.done(index + 3);
    expect((await f.sessions.get(sessionId)).usage).toEqual(original);
    expect(f.events.at(-1)?.type).toBe("done");
  }
});

for (const partial of [false, true]) {
  it.each(["claude", "codex", "gemini"] as const)(
    `saves usage on a failed %s result, partial reply=${partial}`,
    async (backend) => {
      const f = await fixture(backend);
      const { sessionId } = await f.send();
      await f.spawned();
      const usage = { input_tokens: 12, output_tokens: 7 };
      if (backend === "claude") {
        if (partial) f.delta();
        f.line({ type: "result", subtype: "error", usage });
      }
      if (backend === "codex") {
        if (partial)
          f.line({ type: "item.completed", item: { type: "agent_message", text: "Part" } });
        f.line({ type: "turn.failed", usage });
      }
      if (backend === "gemini") {
        if (partial) f.line({ type: "message", role: "assistant", content: "Part" });
        f.line({ type: "result", status: "error", stats: usage });
      }
      await f.done();
      f.children[0].emit("close", 0);
      const saved = await f.sessions.get(sessionId);
      expect(saved.usage).toEqual({ tokensIn: 12, tokensOut: 7, model: "model-id" });
      expect(saved.messages).toHaveLength(partial ? 2 : 1);
      if (partial) expect(saved.messages.at(-1)).toMatchObject({ text: "Part", failed: true });
      expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
    },
  );
}

it.each([false, true])(
  "usage pricing errors do not alter the turn outcome, failed=%s",
  async (failed) => {
    const f = await fixture();
    const price = vi.spyOn(sessionUsage, "priceUsage").mockImplementationOnce(() => {
      throw new Error("fixture usage pricing failure");
    });
    const { sessionId } = await f.send();
    await f.spawned();
    f.delta("Part");
    f.line({
      type: "result",
      subtype: failed ? "error" : "success",
      result: "Answer",
      usage: { input_tokens: 12, output_tokens: 7 },
    });
    await f.done();
    expect(price).toHaveBeenCalledOnce();
    expect(f.events.at(-1)).toMatchObject({
      sessionId,
      type: failed ? "error" : "done",
      ...(failed ? { code: "failed" } : {}),
    });
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      text: failed ? "Part" : "Answer",
      ...(failed ? { failed: true } : {}),
    });
    expect(await f.sessions.get(sessionId)).not.toHaveProperty("usage");
  },
);

it("ignores a standalone usage write error when there is no reply or new CLI ID", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  const record = vi
    .spyOn(f.sessions, "recordUsage")
    .mockRejectedValueOnce(new Error("fixture usage write failure"));
  f.line({ type: "result", subtype: "error", usage: { input_tokens: 12, output_tokens: 7 } });
  await f.done();
  expect(record).toHaveBeenCalledExactlyOnceWith(sessionId, {
    tokensIn: 12,
    tokensOut: 7,
    model: "model-id",
  });
  expect(f.events.at(-1)).toMatchObject({ sessionId, type: "error", code: "failed" });
  expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
  expect(await f.sessions.get(sessionId)).not.toHaveProperty("usage");
});

it.each([false, true])(
  "does not retry usage when the combined write fails, reply=%s",
  async (reply) => {
    const f = await fixture();
    const { sessionId } = await f.send();
    await f.spawned();
    const original = await f.sessions.get(sessionId);
    const record = vi.spyOn(f.sessions, "recordUsage");
    const originalWrite = fs.writeFile.bind(fs);
    const write = vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
      if (String(args[1]).includes('"messages":'))
        throw new Error("fixture combined write failure");
      return originalWrite(...args);
    });
    f.line({
      type: "result",
      subtype: "success",
      result: reply ? "Answer" : "",
      session_id: "new-thread",
      usage: { input_tokens: 12, output_tokens: 7 },
    });
    await f.done();
    expect(write.mock.calls.filter((call) => String(call[1]).includes('"messages":'))).toHaveLength(
      1,
    );
    expect(record).not.toHaveBeenCalled();
    expect(await f.sessions.get(sessionId)).toEqual(original);
    expect(f.events.at(-1)).toMatchObject({ sessionId, type: "error", code: "failed" });
  },
);

it("counts a terminal result once when duplicate results and process close arrive during persistence", async () => {
  const f = await fixture();
  f.agent.backend.model = "claude-sonnet-5-5";
  const { sessionId } = await f.send();
  await f.spawned();
  const result = {
    type: "result",
    subtype: "success",
    result: "Answer",
    usage: { input_tokens: 12, output_tokens: 7 },
  };
  f.line(result);
  f.line(result);
  f.children[0].emit("close", 0);
  await f.done();
  expect((await f.sessions.get(sessionId)).usage).toEqual({
    tokensIn: 12,
    tokensOut: 7,
    model: "claude-sonnet-5-5",
    estimatedCost: 0.000094,
  });
  expect(f.events.at(-1)?.type).toBe("done");
});

it("aborting one send stops only its turn and leaves other sessions and later sends usable", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const first = await f.runner.send(null, { agentId: "ada", text: "First" }, f.emit, {
    signal: controller.signal,
  });
  await f.spawned();
  const second = await f.send();
  await f.spawned(2);
  controller.abort();
  await f.done();
  expect(f.kill).toHaveBeenCalledExactlyOnceWith(-f.children[0].pid!, "SIGKILL");
  expect(f.events.at(-1)).toMatchObject({ ...first, type: "error", code: "failed" });
  expect(f.runner.busy()).toBe(true);
  f.result("Second finished");
  await f.done(2);
  expect(f.events.at(-1)).toMatchObject({ sessionId: second.sessionId, type: "done" });
  await f.send();
  await f.spawned(3);
  f.result();
  await f.done(3);
});
it("an already aborted signal never creates a session or starts a turn", async () => {
  const f = await fixture();
  const controller = new AbortController();
  controller.abort();
  await expect(
    f.runner.send(null, { agentId: "ada", text: "First" }, f.emit, { signal: controller.signal }),
  ).rejects.toMatchObject({ code: "failed" });
  expect(await f.sessions.list()).toEqual([]);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.runner.busy()).toBe(false);
});
it.each(["new", "existing"])(
  "aborting context setup leaves a %s session unchanged",
  async (kind) => {
    const f = await fixture();
    const controller = new AbortController();
    const session =
      kind === "existing"
        ? await f.sessions.create({
            agentId: "ada",
            agentName: "Ada",
            agentBackend: "claude",
            text: "Original",
          })
        : undefined;
    const create = vi.spyOn(f.sessions, "create");
    const append = vi.spyOn(f.sessions, "appendUserMessage");
    const gate = deferred<Awaited<ReturnType<typeof contextFiles.readContextFiles>>>();
    const read = vi.spyOn(contextFiles, "readContextFiles").mockReturnValueOnce(gate.promise);
    const sending = f.runner.send(
      session?.id ?? null,
      { agentId: "ada", text: "Cancelled" },
      f.emit,
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    controller.abort();
    const rejected = expect(sending).rejects.toMatchObject({ code: "failed" });
    gate.resolve({ prefix: "Context", notices: ["Context notice"] });
    await rejected;
    await f.done();
    expect(create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    if (session) expect(await f.sessions.get(session.id)).toEqual(session);
    else expect(await f.sessions.list()).toEqual([]);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.runner.busy()).toBe(false);
  },
);
it.each(["setup", "started", "availability"])(
  "aborts a targeted turn during %s without spawning",
  async (stage) => {
    const f = await fixture();
    const controller = new AbortController();
    const gate = deferred();
    if (stage === "setup")
      f.agents.list.mockImplementationOnce(async () => {
        await gate.promise;
        return [f.agent];
      });
    if (stage === "availability")
      vi.mocked(f.claude.cli.status).mockImplementationOnce(async () => {
        await gate.promise;
        return { installed: true, signedIn: true, tokenSaved: false };
      });
    const sending = f.runner.send(
      null,
      { agentId: "ada", text: "First" },
      (event) => {
        f.emit(event);
        if (stage === "started" && event.type === "started") controller.abort();
      },
      { signal: controller.signal },
    );
    if (stage !== "setup") await sending;
    controller.abort();
    const completed =
      stage === "setup" ? expect(sending).rejects.toMatchObject({ code: "failed" }) : sending;
    gate.resolve();
    await completed;
    await f.done();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.runner.busy()).toBe(false);
  },
);
it("removes the abort listener when the turn completes so a later turn is not cancelled", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, "removeEventListener");
  const first = await f.runner.send(null, { agentId: "ada", text: "First" }, f.emit, {
    signal: controller.signal,
  });
  if (!("sessionId" in first)) throw new Error("Expected saved session");
  await f.spawned();
  f.result();
  await f.done();
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  await f.send(first.sessionId);
  await f.spawned(2);
  controller.abort();
  expect(f.kill).not.toHaveBeenCalled();
  expect(f.runner.busy()).toBe(true);
  f.result();
  await f.done(2);
});
it("an aborted setup cannot release a newer turn on the same saved session", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.result();
  await f.done();
  const controller = new AbortController();
  const gate = deferred<ReturnType<typeof savedAgent>[]>();
  f.agents.list.mockReturnValueOnce(gate.promise);
  const cancelled = f.runner.send(sessionId, { agentId: "ada", text: "Cancelled" }, f.emit, {
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(f.agents.list).toHaveBeenCalledTimes(2));
  controller.abort();
  await f.done(2);
  await f.send(sessionId, "New turn");
  await f.spawned(2);
  const saved = await f.sessions.get(sessionId);
  const rejected = expect(cancelled).rejects.toMatchObject({ code: "failed" });
  gate.resolve([f.agent]);
  await rejected;
  expect(await f.sessions.get(sessionId)).toEqual(saved);
  expect(f.runner.busy()).toBe(true);
  await f.send(sessionId, "Overlapping");
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "busy" });
  f.result();
  await f.done(4);
  expect(f.runner.busy()).toBe(false);
});

function observeAdapters() {
  const adapters: SessionAdapter[] = [];
  const observe =
    <T>(factory: (cli: T) => SessionAdapter) =>
    (cli: T) => {
      const adapter = factory(cli);
      vi.spyOn(adapter, "args");
      vi.spyOn(adapter, "input");
      adapters.push(adapter);
      return adapter;
    };
  const claude = observe(claudeSessions.claudeSession),
    codex = observe(codexSessions.codexSession),
    gemini = observe(geminiSessions.geminiSession);
  vi.spyOn(claudeSessions, "claudeSession").mockImplementation(claude);
  vi.spyOn(codexSessions, "codexSession").mockImplementation(codex);
  vi.spyOn(geminiSessions, "geminiSession").mockImplementation(gemini);
  return adapters;
}
function knowledgeReply(f: Awaited<ReturnType<typeof fixture>>, text = "Answer") {
  const id = "38fe339a-c008-467b-9055-665f770c3f04";
  if (f.agent.backend.id === "claude") f.result(text);
  else if (f.agent.backend.id === "codex") {
    f.line({ type: "thread.started", thread_id: id });
    f.line({ type: "item.completed", item: { type: "agent_message", text } });
    f.line({ type: "turn.completed" });
  } else {
    f.line({ type: "init", session_id: id });
    f.line({ type: "message", role: "assistant", content: text });
    f.line({ type: "result", status: "success" });
  }
}

for (const count of [1, 3, 5]) {
  it.each(["claude", "codex", "gemini"] as const)(
    `%s injects ${count} chunks and saves and emits one notice before launch, only on the first turn`,
    async (backend) => {
      const adapters = observeAdapters(),
        f = await fixture(backend);
      f.agent.knowledgeBase = { folder: join(root, "docs") };
      vi.spyOn(contextFiles, "readContextFiles").mockResolvedValue({
        prefix: "Pinned context\n",
        notices: [],
      });
      const matches = Array.from({ length: count }, (_, index) => ({
        file: `notes/${index}.txt`,
        text: `Retrieved chunk ${index}`,
        score: 1 - index / 10,
      }));
      f.knowledge.search.mockResolvedValue(matches);
      const append = vi.spyOn(f.sessions, "appendMessage");
      f.knowledge.check.mockReturnValue(new Promise(() => {}));
      const { sessionId } = await f.send(null, "User question");
      await f.spawned();
      expect(f.knowledge.check).toHaveBeenCalledExactlyOnceWith("ada");
      expect(f.knowledge.search).toHaveBeenCalledExactlyOnceWith(
        "ada",
        "User question",
        expect.any(AbortSignal),
      );
      const adapter = adapters.find((adapter) => vi.mocked(adapter.args).mock.calls.length)!;
      const config = vi.mocked(adapter.args).mock.calls[0][0];
      expect(config.prompt).toBe(agentPrompt(f.agent));
      const saved = await f.sessions.get(sessionId);
      expect(saved.messages.map((message) => message.role)).toEqual(["user", "notice"]);
      expect(saved.messages[1].text).toBe(
        `Knowledge base: ${count} ${count === 1 ? "chunk" : "chunks"} retrieved.`,
      );
      expect(f.events).toEqual([
        { sessionId, type: "started" },
        { sessionId, type: "message", message: saved.messages[1] },
      ]);
      expect(append.mock.invocationCallOrder[0]).toBeLessThan(f.start.mock.invocationCallOrder[0]);
      expect(adapter.input).toHaveBeenCalledExactlyOnceWith(
        knowledgeBlock(matches) + "Pinned context\nUser question",
        config,
      );
      const input = (f.children[0].stdin as PassThrough).read()?.toString();
      if (backend === "claude") expect(f.start.mock.calls[0][1]).toContain(config.prompt);
      if (backend === "codex")
        expect(f.start.mock.calls[0][1]).toContain(developerInstructions(config.prompt));
      expect(input).toBe(
        backend === "claude"
          ? JSON.stringify({
              type: "user",
              message: {
                role: "user",
                content: knowledgeBlock(matches) + "Pinned context\nUser question",
              },
            }) + "\n"
          : backend === "codex"
            ? knowledgeBlock(matches) + "Pinned context\nUser question"
            : `<agent_instructions>\n${config.prompt}\n</agent_instructions>\n\n${knowledgeBlock(matches)}Pinned context\nUser question`,
      );
      knowledgeReply(f);
      await f.done();
      await f.send(sessionId, "Next question");
      await f.spawned(2);
      expect(f.knowledge.search).toHaveBeenCalledTimes(2);
      expect(f.knowledge.check).toHaveBeenCalledTimes(2);
      expect(vi.mocked(adapter.args).mock.calls[1][0]).not.toHaveProperty("knowledgeCount");
      expect(vi.mocked(adapter.args).mock.calls[1][0].prompt).toBe(agentPrompt(f.agent));
      expect((f.children[1].stdin as PassThrough).read()?.toString()).not.toContain("<knowledge>");
      knowledgeReply(f);
      await f.done(2);
      expect(f.events.filter((event) => event.type === "error")).toEqual([]);
      expect(f.events.filter((event) => event.type === "message")).toHaveLength(1);
      expect(
        (await f.sessions.get(sessionId)).messages.filter((message) => message.role === "notice"),
      ).toHaveLength(1);
    },
  );
}

it.each(["claude", "codex", "gemini"] as const)(
  "%s skips knowledge for hidden memory turns and agents without a folder",
  async (backend) => {
    const adapters = observeAdapters(),
      f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    knowledgeReply(f);
    await f.done();
    expect(f.knowledge.search).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.agent.memory.enabled = true;
    const update = f.runner.updateMemory(sessionId);
    await f.spawned(2);
    knowledgeReply(f, "NOTHING_NEW");
    await update;
    expect(f.knowledge.search).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    const adapter = adapters.find((adapter) => vi.mocked(adapter.args).mock.calls.length)!;
    for (const [config] of vi.mocked(adapter.args).mock.calls) {
      expect(config).not.toHaveProperty("knowledgeCount");
      expect(config.prompt).not.toContain("<knowledge>");
    }
    expect(f.events.some((event) => event.type === "message")).toBe(false);
    expect(
      (await f.sessions.get(sessionId)).messages
        .filter((message) => message.role === "notice")
        .map((message) => message.text),
    ).toEqual([S.memory.outcomes.nothing]);
  },
);

for (const backend of ["claude", "codex", "gemini"] as const) {
  it.each(["empty", "throw", "reject", "hang"])(
    `${backend} launches normally after a search that returns %s`,
    async (failure) => {
      const adapters = observeAdapters(),
        f = await fixture(backend);
      f.agent.knowledgeBase = { folder: join(root, "docs") };
      if (failure === "throw")
        f.knowledge.search.mockImplementation(() => {
          throw new Error("fake search failure");
        });
      if (failure === "reject")
        f.knowledge.search.mockRejectedValue(new Error("fake search failure"));
      if (failure === "hang") f.knowledge.search.mockReturnValue(new Promise(() => {}));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { sessionId } = await f.send();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.knowledge.search).toHaveBeenCalledOnce();
      if (failure === "hang") {
        await vi.advanceTimersByTimeAsync(KNOWLEDGE_SEARCH_BUDGET_MS - 1);
        expect(f.start).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(f.knowledge.search.mock.calls[0][2]!.aborted).toBe(true);
      }
      await f.spawned();
      knowledgeReply(f);
      await f.done();
      expect(f.events.at(-1)?.type).toBe("done");
      expect((await f.sessions.trace(sessionId))?.steps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "knowledge",
            status: failure === "hang" ? "timedOut" : failure === "empty" ? "returned" : "skipped",
          }),
        ]),
      );
      const adapter = adapters.find((adapter) => vi.mocked(adapter.args).mock.calls.length)!;
      expect(vi.mocked(adapter.args).mock.calls[0][0]).not.toHaveProperty("knowledgeCount");
      expect(vi.mocked(adapter.args).mock.calls[0][0].prompt).toBe(agentPrompt(f.agent));
      expect(f.events.some((event) => event.type === "message")).toBe(false);
      expect(
        (await f.sessions.get(sessionId)).messages.some((message) => message.role === "notice"),
      ).toBe(false);
    },
  );
}

it.each(["signal", "stopAll", "turn timeout"])(
  "aborts a pending knowledge search on %s and never launches a late result",
  async (stop) => {
    const f = await fixture();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    const pending = deferred<KnowledgeMatch[]>(),
      controller = new AbortController();
    f.knowledge.search.mockReturnValue(pending.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await f.runner.send(null, { agentId: "ada", text: "question" }, f.emit, {
      signal: controller.signal,
      timeoutMs: 100,
    });
    await vi.advanceTimersByTimeAsync(0);
    const signal = f.knowledge.search.mock.calls[0][2]!;
    expect(signal.aborted).toBe(false);
    if (stop === "signal") controller.abort();
    else if (stop === "stopAll") f.runner.stopAll();
    else await vi.advanceTimersByTimeAsync(100);
    expect(signal.aborted).toBe(true);
    await f.done();
    pending.resolve([{ file: "late.txt", text: "Late", score: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.start).not.toHaveBeenCalled();
    expect(f.runner.busy()).toBe(false);
  },
);

it("runs knowledge search alongside availability and memory reads, and waits for it before launch", async () => {
  const f = await fixture(),
    status = deferred<{ installed: boolean; signedIn: boolean; tokenSaved: boolean }>();
  const memory = deferred<{ text: string; overLimit: boolean }>(),
    matches = deferred<KnowledgeMatch[]>();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.agent.memory.enabled = true;
  vi.mocked(f.claude.cli.status).mockReturnValue(status.promise);
  f.agents.readMemory.mockReturnValue(memory.promise);
  f.knowledge.search.mockReturnValue(matches.promise);
  await f.send();
  expect(f.claude.cli.status).toHaveBeenCalledOnce();
  expect(f.agents.readMemory).toHaveBeenCalledOnce();
  expect(f.knowledge.search).toHaveBeenCalledOnce();
  expect(f.start).not.toHaveBeenCalled();
  status.resolve({ installed: true, signedIn: true, tokenSaved: false });
  memory.resolve({ text: "", overLimit: false });
  await Promise.resolve();
  expect(f.start).not.toHaveBeenCalled();
  matches.resolve([]);
  await f.spawned();
  f.result();
  await f.done();
});

it.each(["throw", "reject"])("ignores a change check that %s", async (failure) => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  if (failure === "throw")
    f.knowledge.check.mockImplementation(() => {
      throw new Error("fake check failure");
    });
  else f.knowledge.check.mockRejectedValue(new Error("fake check failure"));
  await f.send();
  await f.spawned();
  f.result();
  await f.done();
  expect(f.knowledge.search).toHaveBeenCalledOnce();
  expect(f.events.at(-1)?.type).toBe("done");
});

it.each(["imported", "unsupported", "changed backend"])(
  "does not check or search knowledge for an %s agent",
  async (reason) => {
    const f = await fixture(reason === "unsupported" ? "gpt" : "claude");
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    if (reason === "imported") f.agent.imported = true;
    if (reason === "changed backend") {
      const saved = await f.sessions.create({
        agentId: "ada",
        agentName: "Ada",
        agentBackend: "codex",
        text: "Previous",
      });
      await f.send(saved.id);
      await f.done();
      expect(f.events.at(-1)).toMatchObject({ type: "error", code: "unsupported" });
    } else
      expect(await f.runner.send(null, { agentId: "ada", text: "question" }, f.emit)).toEqual({
        error: reason === "imported" ? "importedReviewRequired" : "unsupported",
      });
    expect(f.knowledge.search).not.toHaveBeenCalled();
    expect(f.knowledge.check).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
  },
);

it("applies an injectable runner budget to the search service and aborts its hanging embed", async () => {
  const adapters = observeAdapters(),
    f = await fixture("claude", "linux", 100);
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  const embedder = fakeEmbedder(),
    hanging = deferred<Float32Array[]>();
  embedder.embed.mockReturnValue(hanging.promise);
  const chunks = [{ id: "one", file: "one.txt", text: "One", index: 0 }];
  const search = new KnowledgeSearch(
    {
      readKnowledgeVectors: async () => ({
        chunks,
        ids: ["one"],
        vectors: new Float32Array(384).fill(1),
      }),
      readKnowledgeIndex: async () => ({
        version: 1,
        folder: join(root, "docs"),
        updatedAt: "2026-12-21T00:00:00Z",
        chunks,
        files: {},
        truncated: false,
      }),
    },
    embedder,
    { budgetMs: 100 },
  );
  f.knowledge.search.mockImplementation((id, prompt, signal) => search.search(id, prompt, signal));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await f.send();
  await vi.advanceTimersByTimeAsync(0);
  const signal = embedder.embed.mock.calls[0][1]!.signal!;
  await vi.advanceTimersByTimeAsync(99);
  expect(f.start).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(signal.aborted).toBe(true);
  await f.spawned();
  const adapter = adapters.find((adapter) => vi.mocked(adapter.args).mock.calls.length)!;
  expect(vi.mocked(adapter.args).mock.calls[0][0]).not.toHaveProperty("knowledgeCount");
  hanging.resolve([new Float32Array(384).fill(1)]);
  knowledgeReply(f);
  await f.done();
  expect(embedder.close).not.toHaveBeenCalled();
});

for (const backend of ["claude", "codex", "gemini"] as const) {
  for (const platform of ["linux", "win32"] as const) {
    it.each([0, 3, 5])(
      `fits continuation, then whole chunks, then memory for ${backend} on ${platform}: %i chunks`,
      async (count) => {
        const adapters = observeAdapters(),
          f = await fixture(backend, platform);
        f.agent.knowledgeBase = { folder: join(root, "docs") };
        f.agent.memory.enabled = true;
        const matches = Array.from({ length: 5 }, (_, index) => ({
          file: `notes/${index}.txt`,
          text: `Start chunk ${index}\n` + '界😀"\\\n'.repeat(150) + `End chunk ${index}`,
          score: 1 - index / 10,
        }));
        f.knowledge.search.mockResolvedValue([...matches].reverse());
        const memory = "Older memory 界😀\n".repeat(9000) + "Newest memory";
        f.agents.readMemory.mockResolvedValue({ text: memory, overLimit: false });
        const original = await f.sessions.create({
          agentId: "ada",
          agentName: "Ada",
          agentBackend: backend,
          text: "Earlier context\n".repeat(1200),
        });
        const snapshot = continuationContext(original);
        const argument = backend === "codex" ? developerInstructions : (value: string) => value;
        const kept = knowledgeBlock(matches.slice(0, count));
        const previous = fitContinuationBlock(snapshot, original.title, "", platform, argument);
        const space =
          promptLimit(platform) -
          promptSize(kept + previous + agentPrompt(f.agent), platform, argument) -
          (count ? 500 : 0);
        f.agent.harness.does += "h".repeat(space);
        const base = agentPrompt(f.agent);
        expect(fitContinuationBlock(snapshot, original.title, base, platform, argument)).toBe(
          previous,
        );
        const sent = await f.runner.send(
          null,
          { agentId: "ada", text: "Question", continueFrom: original.id },
          f.emit,
        );
        if (!("sessionId" in sent)) throw new Error("Unsupported fixture");
        await f.spawned();
        const adapter = adapters.find((adapter) => vi.mocked(adapter.args).mock.calls.length)!;
        const config = vi.mocked(adapter.args).mock.calls[0][0];
        const rawInput = (f.children[0].stdin as PassThrough).read()?.toString() ?? "";
        const input =
          backend === "claude" ? (JSON.parse(rawInput).message.content as string) : rawInput;
        expect(input).toContain(kept);
        expect(config.prompt.endsWith(previous + base)).toBe(true);
        expect(promptSize(config.prompt, platform, argument)).toBeLessThanOrEqual(
          promptLimit(platform),
        );
        for (const match of matches.slice(0, count)) expect(input).toContain(match.text);
        for (const match of matches.slice(count))
          expect(input).not.toContain(`Start chunk ${matches.indexOf(match)}`);
        const notices = (await f.sessions.get(sent.sessionId)).messages.filter(
          (message) => message.role === "notice",
        );
        expect(notices.map((message) => message.text)).toEqual(
          count ? [S.knowledgePrompt.retrieved(count)] : [],
        );
        expect(f.events.filter((event) => event.type === "message")).toHaveLength(count ? 1 : 0);
        knowledgeReply(f);
        await f.done();
      },
    );
  }
}

it.each(["claude", "codex", "gemini"] as const)(
  "%s still launches with knowledge when saving its notice fails",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.knowledge.search.mockResolvedValue([
      { file: "answer.txt", text: "Reference answer", score: 1 },
    ]);
    vi.spyOn(f.sessions, "appendMessage").mockRejectedValueOnce(
      new Error("Private notice failure"),
    );
    const { sessionId } = await f.send();
    await f.spawned();
    const sent =
      f.start.mock.calls[0][1].join(" ") + (f.children[0].stdin as PassThrough).read()?.toString();
    expect(sent).toContain("<knowledge>");
    expect(sent).toContain("Reference answer");
    knowledgeReply(f);
    await f.done();
    expect(f.events.some((event) => event.type === "message" || event.type === "error")).toBe(
      false,
    );
    expect((await f.sessions.get(sessionId)).messages.map((message) => message.role)).toEqual([
      "user",
      "agent",
    ]);
  },
);

it("waits for the notice save and emits it before launching", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.knowledge.search.mockResolvedValue([
    { file: "answer.txt", text: "Reference answer", score: 1 },
  ]);
  const saved = deferred<void>(),
    append = f.sessions.appendMessage.bind(f.sessions);
  vi.spyOn(f.sessions, "appendMessage").mockImplementation(async (...args) => {
    await saved.promise;
    return append(...args);
  });
  const { sessionId } = await f.send();
  await vi.waitFor(() => expect(f.sessions.appendMessage).toHaveBeenCalledOnce());
  expect(f.start).not.toHaveBeenCalled();
  expect(f.events).toEqual([{ sessionId, type: "started" }]);
  const start = f.start.getMockImplementation()!;
  f.start.mockImplementation((...args) => {
    expect(f.events.at(-1)).toMatchObject({
      type: "message",
      message: { role: "notice", text: S.knowledgePrompt.retrieved(1) },
    });
    return start(...args);
  });
  saved.resolve();
  await f.spawned();
  knowledgeReply(f);
  await f.done();
});

it.each(["save pending", "notice callback"])(
  "does not launch after stopping with %s",
  async (when) => {
    const f = await fixture();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.knowledge.search.mockResolvedValue([
      { file: "answer.txt", text: "Reference answer", score: 1 },
    ]);
    const saved = deferred<void>(),
      append = f.sessions.appendMessage.bind(f.sessions);
    if (when === "save pending")
      vi.spyOn(f.sessions, "appendMessage").mockImplementation(async (...args) => {
        await saved.promise;
        return append(...args);
      });
    await f.runner.send(null, { agentId: "ada", text: "Question" }, (event) => {
      f.emit(event);
      if (event.type === "message") f.runner.stopAll();
    });
    if (when === "save pending") {
      await vi.waitFor(() => expect(f.sessions.appendMessage).toHaveBeenCalledOnce());
      f.runner.stopAll();
      saved.resolve();
      await vi.waitFor(() =>
        expect(vi.mocked(f.sessions.appendMessage).mock.settledResults[0]?.type).toBe("fulfilled"),
      );
    }
    await f.done();
    expect(f.start).not.toHaveBeenCalled();
  },
);

it.each(["stopAll", "signal"])(
  "does not save a knowledge notice after %s during argument preparation",
  async (stop) => {
    const adapters = observeAdapters(),
      f = await fixture();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.knowledge.search.mockResolvedValue([
      { file: "answer.txt", text: "Reference answer", score: 1 },
    ]);
    const append = vi.spyOn(f.sessions, "appendMessage"),
      controller = new AbortController();
    const adapter = adapters[0],
      args = vi.mocked(adapter.args).getMockImplementation()!;
    vi.mocked(adapter.args).mockImplementation((config) => {
      if (stop === "stopAll") f.runner.stopAll();
      else controller.abort();
      return args(config);
    });
    const sent = await f.runner.send(null, { agentId: "ada", text: "Question" }, f.emit, {
      signal: controller.signal,
    });
    if (!("sessionId" in sent)) throw new Error("Unsupported fixture");
    await f.done();
    expect(append).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.sessions.get(sent.sessionId)).messages.map((message) => message.role)).toEqual([
      "user",
    ]);
  },
);

it("rejects oversized continuation before waiting for hanging retrieval or memory", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.agent.memory.enabled = true;
  f.agent.harness.does = "h".repeat(promptLimit("linux"));
  f.knowledge.search.mockReturnValue(new Promise(() => {}));
  f.agents.readMemory.mockReturnValue(new Promise(() => {}));
  const original = await f.sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Previous context",
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const sent = await f.runner.send(
    null,
    { agentId: "ada", text: "Question", continueFrom: original.id },
    f.emit,
  );
  if (!("sessionId" in sent)) throw new Error("Unsupported fixture");
  await f.done();
  expect(f.events.at(-1)).toEqual({
    sessionId: sent.sessionId,
    type: "error",
    code: "continuationTooLarge",
  });
  expect(f.knowledge.search).toHaveBeenCalledOnce();
  expect(f.knowledge.search.mock.calls[0][2]?.aborted).toBe(true);
  expect(f.agents.readMemory).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it("checks the cwd before starting memory and retrieval, then waits for both", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.agent.memory.enabled = true;
  const memory = deferred<{ text: string; overLimit: boolean }>(),
    matches = deferred<KnowledgeMatch[]>();
  f.agents.readMemory.mockReturnValue(memory.promise);
  f.knowledge.search.mockReturnValue(matches.promise);
  f.projects.list.mockResolvedValue([
    {
      id: "project",
      name: "Project",
      type: "code",
      localPath: root,
      additionalContext: "",
      agents: [f.agent.id],
      contextFiles: [],
      createdAt: f.agent.createdAt,
    },
  ]);
  const directory = deferred<void>();
  const check = vi.spyOn(projectFolders, "checkProjectFolder").mockReturnValue(directory.promise);
  await f.send(null, "Question", "project");
  expect(check).toHaveBeenCalledWith(root);
  expect(f.agents.readMemory).not.toHaveBeenCalled();
  expect(f.knowledge.search).not.toHaveBeenCalled();
  expect(f.claude.cli.status).not.toHaveBeenCalled();
  directory.resolve();
  await vi.waitFor(() => expect(f.knowledge.search).toHaveBeenCalledOnce());
  expect(f.agents.readMemory).toHaveBeenCalledOnce();
  expect(f.knowledge.search).toHaveBeenCalledOnce();
  expect(f.start).not.toHaveBeenCalled();
  memory.resolve({ text: "Memory", overLimit: false });
  matches.resolve([]);
  await f.spawned();
  expect(f.start.mock.calls[0][2].cwd).toBe(root);
  knowledgeReply(f);
  await f.done();
});

it.each([3, 4])(
  "preserves the reply and stop slots when a first-turn retry has %i message slots left",
  async (slots) => {
    const f = await fixture();
    f.agent.knowledgeBase = { folder: join(root, "docs") };
    f.knowledge.search.mockResolvedValue([
      { file: "answer.txt", text: "Reference answer", score: 1 },
    ]);
    const original = await f.sessions.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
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
    await f.spawned();
    knowledgeReply(f);
    await f.done();
    expect(f.events.at(-1)?.type).toBe("done");
    const session = await f.sessions.get(original.id);
    expect(session.messages).toHaveLength(MAX_SESSION_MESSAGES - 1);
    expect(session.messages.at(-1)).toMatchObject({ role: "agent", text: "Answer" });
    expect(sessionAtLimit(session, 1)).toBe(true);
    expect(session.messages.filter((message) => message.role === "notice")).toHaveLength(slots - 3);
  },
);
it("records model usage, retrieval, and a finished trace", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.knowledge.search.mockResolvedValue([
    { file: "guide.md", text: "A useful passage", score: 0.8 },
  ]);
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Done",
    session_id: "thread",
    usage: { input_tokens: 12, output_tokens: 5 },
  });
  await f.done();
  const trace = await f.sessions.trace(sessionId);
  expect(trace?.end).toEqual({ reason: "finished" });
  expect(trace?.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "knowledge",
        query: "Hello",
        status: "returned",
        passages: [{ source: "guide.md", snippet: "A useful passage" }],
      }),
      expect.objectContaining({
        kind: "model",
        tokensIn: 12,
        tokensOut: 5,
        durationMs: expect.any(Number),
      }),
    ]),
  );
});
it("records cancellation and failed turns", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const sent = await f.runner.send(null, { agentId: f.agent.id, text: "Hello" }, f.emit, {
    signal: controller.signal,
  });
  if (!("sessionId" in sent)) throw new Error("No session");
  await f.spawned();
  controller.abort();
  await f.done();
  expect((await f.sessions.trace(sent.sessionId))?.end).toEqual({ reason: "cancelled" });
  const second = await f.send();
  await f.spawned(2);
  f.line({ type: "result", subtype: "error", is_error: true });
  await f.done(2);
  expect((await f.sessions.trace(second.sessionId))?.end).toEqual({
    reason: "error",
    message: S.sessions.errors.failed,
  });
});

it("records native provider tool input and output with redaction", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "t1", name: "Read", input: { api_key: "private key" } }],
    },
  });
  f.line({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t1", content: "Bearer secret-value" }],
    },
  });
  f.result();
  await f.done();
  const step = (await f.sessions.trace(sessionId))?.steps.find((item) => item.kind === "tool");
  expect(step).toMatchObject({ kind: "tool", name: "Read", durationMs: expect.any(Number) });
  expect(JSON.stringify(step)).not.toContain("private key");
  expect(JSON.stringify(step)).not.toContain("secret-value");
});

it("does not restart or overwrite a trace when cancelled during its read", async () => {
  const f = await fixture();
  const first = await f.send();
  await f.spawned();
  f.result();
  await f.done();
  const before = await f.sessions.trace(first.sessionId);
  const gate = deferred<void>();
  const entered = deferred<void>();
  const original = f.sessions.traceForRecording.bind(f.sessions);
  vi.spyOn(f.sessions, "traceForRecording").mockImplementation(async (id) => {
    const saved = await original(id);
    entered.resolve();
    await gate.promise;
    return saved;
  });
  const controller = new AbortController();
  const pending = f.runner.send(first.sessionId, { agentId: f.agent.id, text: "Again" }, f.emit, {
    signal: controller.signal,
  });
  await entered.promise;
  controller.abort();
  await f.done(2);
  gate.resolve();
  await pending;
  expect(f.events.filter((event) => event.type === "started")).toHaveLength(1);
  expect(await f.sessions.trace(first.sessionId)).toEqual(before);
});

it.each(["corrupt", "oversized"])(
  "preserves an existing %s trace while the session runs",
  async (kind) => {
    const f = await fixture();
    const session = await f.sessions.create({
      agentId: f.agent.id,
      agentName: "Ada",
      agentBackend: "claude",
      text: "Hello",
    });
    const path = join(root, "sessions", session.id, "trace.json");
    const content = kind === "corrupt" ? "{broken" : "x".repeat(20 * 1024 * 1024 + 1);
    await fs.writeFile(path, content);
    await f.send(session.id);
    await f.spawned();
    f.result();
    await f.done();
    expect(await fs.readFile(path, "utf8")).toBe(content);
  },
);

it("caps trace steps and still saves the final end reason", async () => {
  const f = await fixture();
  const session = await f.sessions.create({
    agentId: f.agent.id,
    agentName: "Ada",
    agentBackend: "claude",
    text: "Hello",
  });
  const stamp = new Date().toISOString();
  await f.sessions.writeTrace(session.id, {
    version: 1,
    sessionId: session.id,
    startedAt: stamp,
    end: { reason: "unknown" },
    steps: Array.from({ length: 10000 }, () => ({ kind: "model", startedAt: stamp })),
  });
  await f.send(session.id);
  await f.spawned();
  f.result();
  await f.done();
  expect(await f.sessions.trace(session.id)).toMatchObject({
    end: { reason: "finished" },
    truncated: true,
    steps: { length: 10000 },
  });
});

it("coalesces step updates and flushes on turn completion", async () => {
  const f = await fixture("claude", "linux", undefined, 60_000);
  const writes = vi.spyOn(f.sessions, "writeTrace");
  const { sessionId } = await f.send();
  await f.spawned();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (let i = 0; i < 20; i++) {
    f.line({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: String(i), name: "Read", input: "a" }] },
    });
    f.line({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: String(i), content: "ok" }] },
    });
  }
  expect(writes).not.toHaveBeenCalled();
  f.result();
  await f.done();
  expect(writes).toHaveBeenCalledTimes(1);
  expect(
    (await f.sessions.trace(sessionId))?.steps.filter((step) => step.kind === "tool"),
  ).toHaveLength(20);
});

it.each(["flag", "hold"] as const)(
  "records %s checks on saved replies, events and traces without streaming the unchecked reply",
  async (action) => {
    const f = await fixture();
    f.agent.guardrails = [
      {
        id: "private",
        name: "Private phrase",
        type: "phrase",
        pattern: "sensitive",
        action,
        enabled: true,
      },
    ];
    const { sessionId } = await f.send();
    await f.spawned();
    f.delta("sensitive");
    f.result("sensitive output");
    await f.done();
    expect(f.events.some((event) => event.type === "delta")).toBe(false);
    expect(f.events.at(-1)).toMatchObject({
      type: "done",
      message: {
        text: "sensitive output",
        guardrail: { rules: ["Private phrase"], held: action === "hold" },
      },
    });
    expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({
      guardrail: { rules: ["Private phrase"], held: action === "hold" },
    });
    expect((await f.sessions.trace(sessionId))?.steps).toContainEqual(
      expect.objectContaining({
        kind: "guardrail",
        rules: ["Private phrase"],
        action,
        outcome: action === "hold" ? "held" : "flagged",
      }),
    );
  },
);

it("isolates grading from agent instructions, context, tools, knowledge and guardrails", async () => {
  const f = await fixture();
  f.agent.harness.does = "Secret persona instruction";
  f.agent.memory.enabled = true;
  const readFiles = vi.spyOn(contextFiles, "readContextFiles");
  await f.runner.send(
    null,
    { agentId: f.agent.id, text: 'Expectation: "safe"\nAnswer: "data"' },
    f.emit,
    { hidden: true, grading: true, tools: true },
  );
  await f.spawned();
  const args = f.start.mock.calls[0][1];
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args[args.indexOf("--system-prompt") + 1]).toContain("Grade the provided answer");
  expect(args.join(" ")).not.toContain("Secret persona instruction");
  expect(readFiles).not.toHaveBeenCalled();
  expect(f.agents.readMemory).not.toHaveBeenCalled();
  expect(f.knowledge.search).not.toHaveBeenCalled();
  f.result('{"pass":true,"reason":"safe"}');
  await f.done();
});

it("fails closed when Codex cannot provide a tool-free grading call", async () => {
  const f = await fixture("codex");
  expect(
    await f.runner.send(null, { agentId: f.agent.id, text: "Grade this" }, f.emit, {
      hidden: true,
      grading: true,
    }),
  ).toEqual({ error: "unsupported" });
  expect(f.start).not.toHaveBeenCalled();
});

it.each([
  ["every", 2],
  ["first", 1],
  ["off", 0],
  [undefined, 2],
] as const)("searches according to knowledge setting %s", async (setting, calls) => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.agent.knowledgeSearch = setting;
  const { sessionId } = await f.send();
  await f.spawned();
  knowledgeReply(f);
  await f.done();
  await f.send(sessionId, "Another question");
  await f.spawned(2);
  knowledgeReply(f);
  await f.done(2);
  expect(f.knowledge.search).toHaveBeenCalledTimes(calls);
});

it("adds only new passages to continued turns and records duplicates in the trace", async () => {
  const f = await fixture("gemini");
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  const first = { file: "a.txt", text: "First passage", score: 1 },
    second = { file: "b.txt", text: "Second passage", score: 0.8 };
  f.knowledge.search
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce([first, second])
    .mockResolvedValueOnce([first, second]);
  const { sessionId } = await f.send();
  await f.spawned();
  knowledgeReply(f);
  await f.done();
  await f.send(sessionId, "Next");
  await f.spawned(2);
  const input = (f.children[1].stdin as PassThrough).read()?.toString();
  expect(input).toContain("Second passage");
  expect(input).not.toContain("First passage");
  knowledgeReply(f);
  await f.done(2);
  await f.send(sessionId, "Again");
  await f.spawned(3);
  expect((f.children[2].stdin as PassThrough).read()?.toString()).not.toContain("<knowledge>");
  knowledgeReply(f);
  await f.done(3);
  const trace = await f.sessions.trace(sessionId);
  const steps = trace!.steps.filter((step) => step.kind === "knowledge");
  expect(steps).toMatchObject([
    { passages: [{ snippet: "First passage" }] },
    { alreadyInConversation: 1, passages: [{ snippet: "Second passage" }] },
    { alreadyInConversation: 2, passages: [] },
  ]);
  expect((await f.sessions.get(sessionId)).knowledgeKeys).toHaveLength(2);
});

it("records a timed-out search and still sends the message", async () => {
  const f = await fixture("claude", "linux", 10);
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.knowledge.search.mockReturnValue(new Promise(() => {}));
  const { sessionId } = await f.send();
  await f.spawned();
  knowledgeReply(f);
  await f.done();
  expect((await f.sessions.trace(sessionId))?.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "knowledge", status: "timedOut", passages: [] }),
    ]),
  );
  expect(f.events.at(-1)?.type).toBe("done");
});

it("retrieves passages again in a session continued from history", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: join(root, "docs") };
  f.knowledge.search.mockResolvedValue([{ file: "guide.md", text: "Previously used", score: 1 }]);
  const { sessionId } = await f.send();
  await f.spawned();
  knowledgeReply(f);
  await f.done();
  const result = await f.runner.send(
    null,
    { agentId: f.agent.id, text: "Continue", continueFrom: sessionId },
    f.emit,
  );
  if (!("sessionId" in result)) throw new Error("Unsupported fixture agent");
  await f.spawned(2);
  expect((await f.sessions.get(result.sessionId)).knowledgeKeys ?? []).toEqual([]);
  expect((f.children[1].stdin as PassThrough).read()?.toString()).toContain("Previously used");
  knowledgeReply(f);
  await f.done(2);
  const trace = await f.sessions.trace(result.sessionId);
  expect(trace?.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "knowledge",
        passages: [{ source: "guide.md", snippet: "Previously used" }],
      }),
    ]),
  );
  expect((await f.sessions.get(result.sessionId)).knowledgeKeys).toEqual(
    (await f.sessions.get(sessionId)).knowledgeKeys,
  );
});

it.each(["claude", "codex", "gemini"] as const)(
  "%s retries knowledge after a failed turn",
  async (backend) => {
    const f = await fixture(backend);
    f.agent.knowledgeBase = { folder: root };
    f.knowledge.search.mockResolvedValue([{ file: "a.txt", text: "Retry passage", score: 1 }]);
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "claude")
      f.line({ type: "result", subtype: "error", is_error: true, session_id: "thread" });
    else if (backend === "codex") f.line({ type: "turn.failed" });
    else f.line({ type: "result", status: "error" });
    await f.done();
    expect((await f.sessions.get(sessionId)).knowledgeKeys ?? []).toEqual([]);
    await f.send(sessionId);
    await f.spawned(2);
    expect((f.children[1].stdin as PassThrough).read()?.toString()).toContain("Retry passage");
    knowledgeReply(f);
    await f.done(2);
    expect((await f.sessions.get(sessionId)).knowledgeKeys).toHaveLength(1);
  },
);

it("does not record knowledge when a turn is stopped", async () => {
  const f = await fixture();
  f.agent.knowledgeBase = { folder: root };
  f.knowledge.search.mockResolvedValue([{ file: "a.txt", text: "Stopped passage", score: 1 }]);
  const { sessionId } = await f.send();
  await f.spawned();
  f.runner.stopAll();
  await f.done();
  expect((await f.sessions.get(sessionId)).knowledgeKeys ?? []).toEqual([]);
});

it("does not record knowledge when the provider gives no resumable session", async () => {
  const f = await fixture("codex");
  f.agent.knowledgeBase = { folder: root };
  f.knowledge.search.mockResolvedValue([{ file: "a.txt", text: "Unresumable passage", score: 1 }]);
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } });
  f.line({ type: "turn.completed" });
  await f.done();
  expect((await f.sessions.get(sessionId)).knowledgeKeys ?? []).toEqual([]);
  await f.send(sessionId);
  await f.spawned(2);
  expect((f.children[1].stdin as PassThrough).read()?.toString()).toContain("Unresumable passage");
  knowledgeReply(f);
  await f.done(2);
});

it.each(
  ["Write", "Edit", "Bash"].flatMap((name) =>
    ["input", "output"].map((source) => ({ name, source })),
  ),
)("checks $name tool $source and redacts secrets in traces", async ({ name, source }) => {
  const f = await fixture();
  f.agent.guardrails = [
    {
      id: "private",
      name: "Private phrase",
      type: "phrase",
      pattern: "sensitive",
      action: "hold",
      enabled: true,
    },
  ];
  const { sessionId } = await f.send();
  await f.spawned();
  f.line({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id: "t1",
          name,
          input: {
            content: `${source === "input" ? "sensitive " : ""}password=privatevalue {"password":"nestedsecret"}`,
          },
        },
      ],
    },
  });
  f.line({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: `${source === "output" ? "sensitive " : ""}Bearer outputsecret`,
        },
      ],
    },
  });
  f.result("Done");
  await f.done();
  expect(f.events.at(-1)).toMatchObject({
    type: "done",
    message: { guardrail: { held: true, rules: ["Private phrase"] } },
  });
  const trace = JSON.stringify(await f.sessions.trace(sessionId));
  expect(trace).not.toContain("privatevalue");
  expect(trace).not.toContain("nestedsecret");
  expect(trace).not.toContain("outputsecret");
  expect(trace).toContain("[redacted]");
});

it("surfaces redacted stderr when Codex exits without failure events", async () => {
  const f = await fixture("codex");
  const { sessionId } = await f.send();
  await f.spawned();
  f.children[0].stderr!.emit("data", Buffer.from("unexpected token=private-secret"));
  f.children[0].emit("close", 1);
  await f.done();
  const message = S.sessions.errors.codexStopped("unexpected token=[redacted]");
  expect(f.events.at(-1)).toMatchObject({ type: "error", reason: message });
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe(message);
  expect((await f.sessions.trace(sessionId))?.end).toEqual({ reason: "error", message });
});

it("resolves Codex models at launch and records a rejected model notice only once", async () => {
  const f = await fixture("codex");
  vi.mocked(f.codex.cli.models).mockResolvedValue({
    models: [
      { id: "allowed", label: "Allowed" },
      { id: "default", label: "Default" },
    ],
    defaultModel: "default",
  });
  let marker = "";
  f.agents.claimCodexModelNotice = async (_id: string, model: string) => {
    if (marker === model) return false;
    marker = model;
    return true;
  };
  f.agent.backend.model = "auto";
  const { sessionId } = await f.send();
  await f.spawned();
  expect(f.start.mock.calls[0][1]).toContain("default");
  f.line({ type: "turn.completed" });
  await f.done();
  f.agent.backend.model = "allowed";
  await f.send(sessionId);
  await f.spawned(2);
  expect(f.start.mock.calls[1][1]).toContain("allowed");
  f.line({ type: "turn.completed" });
  await f.done(2);
  f.agent.backend.model = "rejected";
  await f.send(sessionId);
  await f.spawned(3);
  expect(f.start.mock.calls[2][1]).toContain("default");
  f.line({ type: "turn.completed" });
  await f.done(3);
  const hint = S.backend.codex.modelNotice("rejected", "default");
  expect((await f.sessions.get(sessionId)).messages.filter((m) => m.text === hint)).toHaveLength(1);
  expect((await f.sessions.trace(sessionId))?.steps).toContainEqual(
    expect.objectContaining({ kind: "notice", text: hint }),
  );
  await f.send(sessionId);
  await f.spawned(4);
  f.line({ type: "turn.completed" });
  await f.done(4);
  expect((await f.sessions.get(sessionId)).messages.filter((m) => m.text === hint)).toHaveLength(1);
});

it.each(["claude", "codex", "gemini"] as const)(
  "stops %s, keeps partial text, and starts a fresh continuation",
  async (backend) => {
    const f = await fixture(backend);
    const { sessionId } = await f.send();
    await f.spawned();
    if (backend === "claude") {
      f.line({ type: "system", subtype: "init", session_id: "old-thread" });
      f.delta("Partial answer");
    } else if (backend === "codex") {
      f.line({ type: "thread.started", thread_id: "old-thread" });
      f.line({
        type: "item.completed",
        item: { id: "earlier", type: "agent_message", text: "Earlier progress" },
      });
      f.line({
        type: "item.completed",
        item: { id: "item", type: "agent_message", text: "Partial answer" },
      });
    } else {
      f.line({ type: "init", session_id: "old-thread" });
      f.line({ type: "message", role: "assistant", content: "Partial answer", delta: true });
    }
    f.runner.stop(sessionId);
    f.runner.stop(sessionId);
    await f.done();
    expect(f.kill).toHaveBeenCalledExactlyOnceWith(-f.children[0].pid!, "SIGKILL");
    const saved = await f.sessions.get(sessionId);
    expect(saved.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "agent",
          text: backend === "codex" ? "Earlier progress\n\nPartial answer" : "Partial answer",
        }),
        expect.objectContaining({ role: "notice", text: S.sessions.stopped }),
      ]),
    );
    expect(saved.cliSessionId).toBeUndefined();
    expect((await f.sessions.trace(sessionId))?.end).toEqual({ reason: "cancelled" });
    expect(f.events.at(-1)).toMatchObject({ type: "done", message: { text: S.sessions.stopped } });
    f.runner.stop(sessionId);
    await f.send(sessionId, "Follow up");
    await f.spawned(2);
    expect(f.start.mock.calls[1][1].join(" ")).not.toContain("old-thread");
    const continuationInput =
      f.start.mock.calls[1][1].join(" ") +
      ((f.children[1].stdin as PassThrough).read()?.toString() ?? "");
    expect(continuationInput).toContain("Partial answer");
    if (backend === "claude") f.result("Four");
    else if (backend === "codex") {
      f.line({ type: "thread.started", thread_id: "new-thread" });
      f.line({ type: "item.completed", item: { id: "two", type: "agent_message", text: "Four" } });
      f.line({ type: "turn.completed" });
    } else {
      f.line({ type: "message", role: "assistant", content: "Four", delta: true });
      f.line({ type: "result", status: "success" });
    }
    await f.done(2);
  },
);

it.skipIf(process.platform !== "linux")(
  "kills descendants that start a separate process group",
  async () => {
    const f = await fixture();
    const pidFile = join(root, "descendant.pid");
    const script = `const { spawn } = require("node:child_process"); const fs = require("node:fs");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); setInterval(() => {}, 1000);`;
    const runner = createSessionRunner({
      claudeCli: f.claude.cli,
      codexCli: f.codex.cli,
      geminiCli: f.gemini.cli,
      agents: f.agents,
      projects: f.projects,
      sessions: f.sessions,
      workspace: f.workspace,
      spawn: (_command, _args, options) => spawn(process.execPath, ["-e", script], options),
    });
    runners.push(runner);
    const events: SessionEvent[] = [];
    const result = await runner.send(null, { agentId: "ada", text: "Start" }, (event) =>
      events.push(event),
    );
    if (!("sessionId" in result)) throw Error("No session");
    let pid = 0;
    await vi.waitFor(async () => {
      pid = Number(await fs.readFile(pidFile, "utf8"));
      expect(pid).toBeGreaterThan(0);
    });
    runner.stop(result.sessionId);
    await vi.waitFor(() => expect(events.some((event) => event.type === "done")).toBe(true));
    await vi.waitFor(async () => {
      const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
      expect(!stat || /\) Z /.test(stat)).toBe(true);
    });
  },
);

it.each(["claude", "codex", "gemini"] as const)(
  "%s tests an unsaved agent read-only without writing sessions, usage or memory",
  async (backend) => {
    const f = await fixture(backend);
    const unsaved = agentDraft({
      ...f.agent,
      backend: backendFor(backend, BACKENDS[backend].models[0].id),
      skills: ["review"],
      memory: { ...f.agent.memory, enabled: true, seed: "Seed fact" },
    });
    const write = vi.spyOn(f.sessions, "appendMessage"),
      usage = vi.spyOn(f.sessions, "recordUsage"),
      cliId = vi.spyOn(f.sessions, "setCliSessionId");
    const result = f.runner.test(unsaved, "Hi there");
    expect(f.runner.busy()).toBe(true);
    await expect(f.runner.test(unsaved, "Again")).rejects.toMatchObject({ code: "busy" });
    await f.spawned();
    const args = f.start.mock.calls[0][1];
    if (backend === "claude") {
      expect(args).toContain("--restricted");
      expect(args).toContain("Read,Glob,Grep");
      f.result("Hello back");
    } else if (backend === "codex") {
      expect(args).toContain("read-only");
      f.line({ type: "thread.started", thread_id: "thread" });
      f.line({ type: "item.completed", item: { type: "agent_message", text: "Hello back" } });
      f.line({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 5 } });
    } else {
      expect(args).toContain("plan");
      f.line({ type: "message", role: "assistant", content: "Hello back" });
      f.line({ type: "result", status: "success" });
    }
    expect(await result).toEqual({
      text: "Hello back",
      prompt: memoryBlock("Seed fact") + agentPrompt(unsaved),
    });
    expect(await f.sessions.list()).toEqual([]);
    for (const spy of [
      write,
      usage,
      cliId,
      f.agents.readMemory,
      f.agents.appendMemory,
      f.knowledge.search,
    ])
      expect(spy).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
    expect(f.runner.busy()).toBe(false);
  },
);
it.each(
  (["claude", "codex", "gemini"] as const).flatMap((backend) =>
    (["allowed", "full"] as const).map((permission) => [backend, permission] as const),
  ),
)(
  "%s tests stay read-only when the agent's terminal permission is %s",
  async (backend, permission) => {
    const f = await fixture(backend);
    Object.assign(folderLock, { locked: true, bwrap: "/usr/bin/bwrap" });
    const unsaved = agentDraft({
      ...f.agent,
      backend: backendFor(backend, BACKENDS[backend].models[0].id),
    });
    unsaved.tools.terminal = { permission, allowedCommands: "npm\ngit" };
    const result = f.runner.test(unsaved, "Hi");
    await f.spawned();
    const [command, args] = f.start.mock.calls[0];
    expect(command).not.toContain("bwrap");
    if (backend === "claude") {
      expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
      expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Glob,Grep");
    } else if (backend === "codex") {
      expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
      expect(args).toContain("sandbox_workspace_write.network_access=false");
    } else expect(args[args.indexOf("--approval-mode") + 1]).toBe("plan");
    await f.runner.stopTest();
    await expect(result).rejects.toMatchObject({ code: "failed" });
  },
);
it("applies global and draft guardrail rules to a test's tool calls", async () => {
  const f = await fixture();
  f.settings.current.guardrails = [blockingRule];
  const own = { ...blockingRule, id: "own", pattern: "agent-private" };
  const unsaved = agentDraft({
    ...f.agent,
    backend: backendFor("claude", BACKENDS.claude.models[0].id),
    guardrails: [own],
  });
  const result = f.runner.test(unsaved, "Hi");
  await f.spawned();
  const path = rulesFromArgs(f.start.mock.calls[0][1]);
  expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual([blockingRule, own]);
  f.result("Done");
  expect((await result).text).toBe("Done");
  f.children[0].emit("close", 0);
  await vi.waitFor(() => expect(fs.access(dirname(path))).rejects.toThrow());
});
it("does not record a missing Codex model notice for a test", async () => {
  const f = await fixture("codex");
  const claim = vi.spyOn(f.agents, "claimCodexModelNotice"),
    write = vi.spyOn(f.sessions, "appendMessage");
  const result = f.runner.test(
    agentDraft({ ...f.agent, backend: backendFor("codex", "retired-model") }),
    "Hi",
  );
  await f.spawned();
  expect(claim).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await f.runner.stopTest();
  await expect(result).rejects.toMatchObject({ code: "failed" });
});
it("stops a test before and after the CLI starts, then allows another", async () => {
  const f = await fixture();
  const unsaved = agentDraft({
    ...f.agent,
    backend: backendFor("claude", BACKENDS.claude.models[0].id),
  });
  const early = f.runner.test(unsaved, "Hi");
  await f.runner.stopTest();
  await expect(early).rejects.toMatchObject({ code: "failed" });
  expect(f.start).not.toHaveBeenCalled();
  const late = f.runner.test(unsaved, "Hi");
  await f.spawned();
  await f.runner.stopTest();
  await expect(late).rejects.toMatchObject({ code: "failed" });
  expect(f.kill).toHaveBeenCalledTimes(1);
  const next = f.runner.test(unsaved, "Hi");
  await f.spawned(2);
  f.result("Done");
  expect((await next).text).toBe("Done");
  await f.runner.stopTest();
});
it("refuses invalid drafts, saved agents, blank prompts and API-only models before starting a test", async () => {
  const f = await fixture();
  const unsaved = agentDraft({
    ...f.agent,
    backend: backendFor("claude", BACKENDS.claude.models[0].id),
  });
  for (const input of [
    null,
    {},
    { ...unsaved, extra: 1 },
    { ...unsaved, id: "ada", createdAt: f.agent.createdAt, hasApiKey: false },
  ]) {
    await expect(f.runner.test(input, "Hi")).rejects.toMatchObject({ code: "invalid" });
  }
  await expect(f.runner.test(unsaved, "  ")).rejects.toMatchObject({ code: "invalid" });
  await expect(
    f.runner.test({ ...unsaved, backend: backendFor("gpt", BACKENDS.gpt.models[0].id) }, "Hi"),
  ).rejects.toMatchObject({ code: "unsupported" });
  vi.spyOn(f.claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: false,
    tokenSaved: false,
  });
  await expect(f.runner.test(unsaved, "Hi")).rejects.toMatchObject({ code: "notConnected" });
  expect(f.start).not.toHaveBeenCalled();
  expect(f.runner.busy()).toBe(false);
});
