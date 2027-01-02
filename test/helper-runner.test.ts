import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSessionRunner } from "../src/session-runner.js";
import { SessionFileStore } from "../src/session-files.js";
import type { SavedProject } from "../src/projects/project.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { identity, savedAgent } from "./agent-fixtures.js";
import { sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-helpers-"));
});
afterEach(async () => {
  runners.splice(0).forEach((r) => r.stopAll());
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const ask = (agent: string, task = "Research api_key=secret") =>
  `\`\`\`loom-tool\n${JSON.stringify({ tool: "ask_helper", input: JSON.stringify({ agent, task }) })}\n\`\`\``;
async function fixture(backend: "claude" | "codex" | "gemini" = "claude") {
  const agents = ["lead", "one", "two", "three"].map((id) =>
    savedAgent({
      id,
      identity: identity({ name: id, role: `${id} description`, color: "blue" }),
      backend: { id: backend, model: "claude-sonnet-5-5" },
    }),
  );
  agents[0].helpers = { agentIds: ["one"], maxCalls: 5 };
  agents[1].helpers = { agentIds: ["lead", "two"], maxCalls: 5 };
  agents[2].helpers = { agentIds: ["three"], maxCalls: 5 };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const spawned = sessionSpawnFixture();
  const resolve = async () => ({ command: "/fake/cli", env: {} });
  const kill = vi.fn<typeof process.kill>(() => true);
  const projects = { list: vi.fn(async (): Promise<SavedProject[]> => []) };
  const runner = createSessionRunner({
    agents: {
      list: async () => agents,
      readMemory: async () => ({ text: "", overLimit: false }),
      claimCodexModelNotice: async () => false,
      appendMemory: async () => "added",
    },
    projects,
    sessions,
    workspace: root,
    spawn: spawned.start,
    kill,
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
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const send = async (signal?: AbortSignal, projectId?: string) => {
    const result = await runner.send(
      null,
      { agentId: "lead", text: "Question", projectId },
      (event) => events.push(event),
      { tools: true, signal },
    );
    if (!("sessionId" in result)) throw Error();
    return result.sessionId;
  };
  const wait = (n: number) => vi.waitFor(() => expect(spawned.start).toHaveBeenCalledTimes(n));
  const finish = (index: number, text: string) => {
    const usage = { input_tokens: 10, output_tokens: 5 };
    if (backend === "claude")
      spawned.line(
        { type: "result", subtype: "success", result: text, session_id: `thread-${index}`, usage },
        index,
      );
    else if (backend === "codex") {
      spawned.line({ type: "thread.started", thread_id: `thread-${index}` }, index);
      spawned.line({ type: "item.completed", item: { type: "agent_message", text } }, index);
      spawned.line({ type: "turn.completed", usage }, index);
    } else {
      spawned.line({ type: "init", session_id: `thread-${index}` }, index);
      spawned.line({ type: "message", role: "assistant", content: text }, index);
      spawned.line({ type: "result", status: "success", stats: usage }, index);
    }
    spawned.children[index].emit("close", 0);
  };
  const done = () =>
    vi.waitFor(() =>
      expect(events.some((e) => e.type === "done" || e.type === "error")).toBe(true),
    );
  return { agents, projects, sessions, runner, spawned, send, wait, finish, done, events, kill };
}

it("runs nested helper sessions, redacts the trace and rolls usage up through the tree", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.finish(1, ask("two"));
  await f.wait(3);
  f.finish(2, "Nested answer");
  await f.wait(4);
  f.finish(3, "Helper answer");
  await f.wait(5);
  f.finish(4, "Final answer");
  await f.done();
  const parent = await f.sessions.get(id);
  const child = await f.sessions.get(parent.childSessionIds![0]);
  const grandchild = await f.sessions.get(child.childSessionIds![0]);
  expect(child.parentSessionId).toBe(id);
  expect(grandchild.parentSessionId).toBe(child.id);
  expect((await f.sessions.list()).map((s) => s.id)).toEqual([id]);
  expect(parent.usage).toMatchObject({ tokensIn: 50, tokensOut: 25 });
  expect(child.usage).toMatchObject({ tokensIn: 30, tokensOut: 15 });
  expect(parent.usage!.estimatedCost).toBeGreaterThan(child.usage!.estimatedCost!);
  const step = (await f.sessions.trace(id))!.steps.find((s) => s.kind === "helper");
  expect(step).toMatchObject({
    kind: "helper",
    name: "one",
    status: "ok",
    childSessionId: child.id,
  });
  expect(JSON.stringify(step)).not.toContain("api_key=secret");
  expect(parent.messages.find((m) => m.role === "tool")?.text).toBe("Helper answer");
  await f.sessions.recordUsage(grandchild.id, {
    model: "claude-sonnet-5-5",
    tokensIn: 2,
    tokensOut: 1,
    estimatedCost: 0.001,
  });
  expect((await f.sessions.get(id)).usage!.tokensIn).toBe(52);
  expect((await f.sessions.get(child.id)).usage!.tokensIn).toBe(32);
});

it("rejects calls beyond depth two without starting another child", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.finish(1, ask("two"));
  await f.wait(3);
  f.finish(2, ask("three"));
  await f.wait(4);
  const one = await f.sessions.get((await f.sessions.get(id)).childSessionIds![0]);
  const two = await f.sessions.get(one.childSessionIds![0]);
  expect(two.messages.find((m) => m.role === "tool")?.text).toBe(S.helpers.depth);
  expect(two.childSessionIds).toBeUndefined();
  f.finish(3, "Two");
  await f.wait(5);
  f.finish(4, "One");
  await f.wait(6);
  f.finish(5, "Done");
  await f.done();
});

it("rejects a cycle at call time", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.finish(1, ask("lead"));
  await f.wait(3);
  const child = await f.sessions.get((await f.sessions.get(id)).childSessionIds![0]);
  expect(child.messages.find((m) => m.role === "tool")?.text).toBe(S.helpers.cycle);
  expect(child.childSessionIds).toBeUndefined();
  f.finish(2, "One");
  await f.wait(4);
  f.finish(3, "Done");
  await f.done();
});

it("enforces the root cap across descendants", async () => {
  const f = await fixture();
  f.agents[0].helpers!.maxCalls = 1;
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.finish(1, ask("two"));
  await f.wait(3);
  const child = await f.sessions.get((await f.sessions.get(id)).childSessionIds![0]);
  expect(child.messages.find((m) => m.role === "tool")?.text).toBe(S.helpers.cap);
  expect(child.childSessionIds).toBeUndefined();
  f.finish(2, "One");
  await f.wait(4);
  f.finish(3, "Done");
  await f.done();
});

it("does not pass a held helper answer to the lead", async () => {
  const f = await fixture();
  f.agents[1].guardrails = [
    { id: "hold", name: "Hold", type: "phrase", pattern: "private", action: "hold", enabled: true },
  ];
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  const args = f.spawned.start.mock.calls[1][1];
  const command = JSON.parse(args[args.indexOf("--settings") + 1]).hooks.PreToolUse[0].hooks[0]
    .command as string;
  const directory = dirname(command.match(/'([^']+[/\\]rules\.json)'/)![1]);
  expect((await fs.stat(directory)).isDirectory()).toBe(true);
  f.finish(1, "private answer");
  await f.wait(3);
  await vi.waitFor(async () => {
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
  const parent = await f.sessions.get(id);
  const row = parent.messages.find((m) => m.role === "tool");
  expect(row?.text).toBe(S.helpers.held);
  expect(JSON.stringify(parent)).not.toContain("private answer");
  f.finish(2, "Done");
  await f.done();
});

it("propagates a parent abort to a running child", async () => {
  const f = await fixture();
  const controller = new AbortController();
  await f.send(controller.signal);
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  controller.abort();
  await f.done();
  await vi.waitFor(() => expect(f.runner.busy()).toBe(false));
  expect(f.spawned.start).toHaveBeenCalledTimes(2);
  expect(f.kill).toHaveBeenCalledWith(-10001, "SIGKILL");
});

it.each(["claude", "codex", "gemini"] as const)(
  "%s exposes and completes a helper call",
  async (backend) => {
    const f = await fixture(backend);
    const id = await f.send();
    await f.wait(1);
    f.finish(0, ask("one"));
    await f.wait(2);
    f.finish(1, "Answer");
    await f.wait(3);
    f.finish(2, "Done");
    await f.done();
    expect((await f.sessions.get(id)).messages.find((m) => m.role === "tool")?.text).toBe("Answer");
  },
);

it("does not consume the root cap for a refused call", async () => {
  const f = await fixture();
  f.agents[0].helpers!.maxCalls = 1;
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("missing"));
  await f.wait(2);
  expect((await f.sessions.get(id)).helperCallCount ?? 0).toBe(0);
  f.finish(1, ask("one"));
  await f.wait(3);
  expect((await f.sessions.get(id)).helperCallCount).toBe(1);
  f.finish(2, "Answer");
  await f.wait(4);
  f.finish(3, "Done");
  await f.done();
  expect(
    (await f.sessions.get(id)).messages.filter((m) => m.role === "tool").map((m) => m.text),
  ).toEqual([S.helpers.unavailable, "Answer"]);
});

it("deletes a hidden session's descendants while preserving unrelated sessions", async () => {
  const f = await fixture();
  const base = {
    agentId: "lead",
    agentName: "Lead",
    agentBackend: "claude" as const,
    text: "Question",
  };
  const parent = await f.sessions.create({ ...base, hidden: true });
  const child = await f.sessions.create({ ...base, hidden: true, parentSessionId: parent.id });
  const grandchild = await f.sessions.create({ ...base, hidden: true, parentSessionId: child.id });
  const other = await f.sessions.create({ ...base, hidden: true });
  await f.sessions.deleteHidden(parent.id);
  for (const session of [parent, child, grandchild])
    await expect(f.sessions.get(session.id)).rejects.toThrow();
  expect((await f.sessions.get(other.id)).id).toBe(other.id);
});

it("stopping the lead aborts a running helper and records the stopped trace", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.runner.stop(id);
  f.runner.stop(id);
  await f.done();
  await vi.waitFor(() => expect(f.runner.busy()).toBe(false));
  expect(f.kill).toHaveBeenCalledWith(-10001, "SIGKILL");
  expect((await f.sessions.trace(id))?.end).toEqual({ reason: "cancelled" });
  expect((await f.sessions.get(id)).messages.at(-1)).toMatchObject({
    role: "notice",
    text: S.sessions.stopped,
  });
});

it("offers team members only for this run, lists their roles, and keeps the saved agent unchanged", async () => {
  const f = await fixture();
  const before = structuredClone(f.agents[0].helpers);
  const result = await f.runner.send(
    null,
    { agentId: "lead", text: "Team task" },
    (event) => f.events.push(event),
    { tools: true, teamAgentIds: ["one", "two"] },
  );
  if (!("sessionId" in result)) throw Error();
  await f.wait(1);
  const command = JSON.stringify(f.spawned.start.mock.calls[0]);
  expect(command).toContain("one: one — one description");
  expect(command).toContain("two: two — two description");
  expect(
    (f.spawned.children[0].stdin as import("node:stream").PassThrough).read()?.toString(),
  ).toContain(S.teams.teamPrompt);
  f.finish(0, ask("two", "Do your part"));
  await f.wait(2);
  expect(f.events).toContainEqual(
    expect.objectContaining({
      type: "message",
      message: expect.objectContaining({
        tool: expect.objectContaining({ status: "running", helper: { name: "two" } }),
      }),
    }),
  );
  f.finish(1, "Part done");
  await f.wait(3);
  f.finish(2, "Combined");
  await f.done();
  expect(f.agents[0].helpers).toEqual(before);
  expect((await f.sessions.get(result.sessionId)).messages).toContainEqual(
    expect.objectContaining({
      text: "Part done",
      tool: expect.objectContaining({ helper: expect.objectContaining({ name: "two" }) }),
    }),
  );
});

it("marks a helper stopped by the user and keeps genuine failures distinct", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.wait(1);
  f.finish(0, ask("one"));
  await f.wait(2);
  f.runner.stop(id);
  await f.done();
  await vi.waitFor(() => expect(f.runner.busy()).toBe(false));
  const row = (await f.sessions.get(id)).messages.find((m) => m.role === "tool");
  expect(row).toMatchObject({ text: S.sessions.stopped, tool: { status: "stopped" } });
  expect((await f.sessions.trace(id))?.steps).toContainEqual(
    expect.objectContaining({ kind: "helper", status: "stopped" }),
  );
  const other = await fixture();
  const otherId = await other.send();
  await other.wait(1);
  other.finish(0, ask("one"));
  await other.wait(2);
  other.spawned.children[1].emit("error", new Error("failed"));
  await other.wait(3);
  other.finish(2, "Done");
  await other.done();
  expect((await other.sessions.get(otherId)).messages.find((m) => m.role === "tool")).toMatchObject(
    { tool: { status: "failed" } },
  );
});

it("keeps the saved call cap for a team run", async () => {
  const f = await fixture();
  f.agents[0].helpers!.maxCalls = 1;
  const result = await f.runner.send(
    null,
    { agentId: "lead", text: "Team task" },
    (event) => f.events.push(event),
    { tools: true, teamAgentIds: ["one", "two"] },
  );
  if (!("sessionId" in result)) throw Error();
  await f.wait(1);
  f.finish(0, ask("two"));
  await f.wait(2);
  f.finish(1, "Done");
  await f.wait(3);
  f.finish(2, ask("one"));
  await f.wait(4);
  expect((await f.sessions.get(result.sessionId)).messages).toContainEqual(
    expect.objectContaining({ text: S.helpers.cap }),
  );
  f.finish(3, "Finished");
  await f.done();
});

it("saves team notices in the chat when the lead runs alone", async () => {
  const f = await fixture();
  const notices = [S.teams.missing("Deleted teammate"), S.teams.alone];
  const result = await f.runner.send(
    null,
    { agentId: "lead", text: "Team task" },
    (event) => f.events.push(event),
    { tools: true, teamAgentIds: [], teamNotices: notices },
  );
  if (!("sessionId" in result)) throw Error();
  await f.wait(1);
  expect(
    (await f.sessions.get(result.sessionId)).messages
      .filter((message) => message.role === "notice")
      .map((message) => message.text),
  ).toEqual(notices);
  f.finish(0, "Done");
  await f.done();
});

it("reports an unavailable inherited project as a failed helper and lets the lead continue when restored", async () => {
  const f = await fixture();
  const directory = join(root, "project");
  await fs.mkdir(directory);
  f.projects.list.mockResolvedValue([
    {
      id: "project",
      name: "App",
      type: "code",
      localPath: directory,
      createdAt: f.agents[0].createdAt,
      additionalContext: "",
      agents: [],
      contextFiles: [],
    },
  ]);
  const id = await f.send(undefined, "project");
  await f.wait(1);
  await fs.rename(directory, directory + "-moved");
  const append = f.sessions.appendMessage.bind(f.sessions);
  let helperMessage: unknown;
  vi.spyOn(f.sessions, "appendMessage").mockImplementation(async (sessionId, message, ...rest) => {
    if (sessionId === id && message.role === "tool") {
      helperMessage = message;
      await fs.rename(directory + "-moved", directory);
    }
    return append(sessionId, message, ...rest);
  });
  f.finish(0, ask("one"));
  await f.wait(2);
  expect(helperMessage).toMatchObject({ text: S.helpers.failed, tool: { status: "failed" } });
  const parent = await f.sessions.get(id);
  const child = await f.sessions.get(parent.childSessionIds![0]);
  expect(child).toMatchObject({ projectId: "project", parentSessionId: id });
  expect(child.cliSessionId).toBeUndefined();
  expect(child.messages).toEqual([expect.objectContaining({ role: "user" })]);
  expect((await f.sessions.trace(child.id))?.end).toEqual({
    reason: "error",
    message: S.sessions.errors.projectFolderUnavailable,
  });
  expect(f.spawned.start.mock.calls[1][1]).toContain("thread-0");
  expect(f.spawned.start.mock.calls[1][2].cwd).toBe(directory);
  f.finish(1, "Lead continues");
  await f.done();
  expect((await f.sessions.trace(id))?.steps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "helper", status: "failed", childSessionId: child.id }),
    ]),
  );
  expect(f.events.at(-1)).toMatchObject({ type: "done", message: { text: "Lead continues" } });
  expect(f.runner.busy()).toBe(false);
});

it("rechecks the project before a tool-chain follow-up and releases the lead when it is missing", async () => {
  const f = await fixture();
  const directory = join(root, "project");
  await fs.mkdir(directory);
  f.projects.list.mockResolvedValue([
    {
      id: "project",
      name: "App",
      type: "code",
      localPath: directory,
      createdAt: f.agents[0].createdAt,
      additionalContext: "",
      agents: [],
      contextFiles: [],
    },
  ]);
  const id = await f.send(undefined, "project");
  await f.wait(1);
  await fs.rename(directory, directory + "-moved");
  f.finish(0, ask("unavailable-helper"));
  await f.done();
  expect(f.events.at(-1)).toEqual({
    sessionId: id,
    type: "error",
    code: "projectFolderUnavailable",
  });
  expect(f.spawned.start).toHaveBeenCalledOnce();
  expect((await f.sessions.get(id)).messages.at(-1)).toMatchObject({
    role: "tool",
    tool: { status: "refused" },
  });
  expect(f.runner.busy()).toBe(false);
});
