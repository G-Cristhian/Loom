import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import { fitMemoryPrompt, memoryBlock } from "../src/agents/agent-memory.js";
import { agentPrompt } from "../src/agents/agent-prompt.js";
import {
  continuationBlock,
  continuationContext,
  fitContinuationBlock,
} from "../src/sessions/session-continuation.js";
import { tomlString } from "../src/sessions/codex-session.js";
import { projectContext } from "../src/projects/context.js";
import type { SessionEvent, SessionInput } from "../src/sessions/session.js";
import { savedAgent } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-continuation-runner-"));
});
afterEach(async () => {
  runners.splice(0).forEach((runner) => runner.stopAll());
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function fixture(
  backend: "claude" | "codex" | "gemini" = "claude",
  platform: NodeJS.Platform = "linux",
) {
  const claude = claudeFixture(),
    codex = codexFixture(),
    gemini = geminiFixture();
  await gemini.key.save("fixture-key");
  vi.spyOn(claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  vi.spyOn(codex.cli, "status").mockResolvedValue({ installed: true, signedIn: true });
  const agent = savedAgent({ backend: { id: backend, model: "fixture-model" } });
  agent.memory.enabled = true;
  const agents = {
    list: async () => [agent],
    readMemory: vi.fn(async () => ({ text: "Memory fact", overLimit: false })),
    claimCodexModelNotice: async () => false,
    appendMemory: vi.fn(async () => "added" as const),
  };
  const project = {
    id: "project",
    name: "Project",
    type: "code" as const,
    additionalContext: "Project context",
    agents: [],
    contextFiles: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const created = await sessions.create({
    agentId: "original-agent",
    agentName: "Original agent",
    agentBackend: "claude",
    text: "Earlier prompt",
    title: "Original title",
  });
  const original = await sessions.appendMessage(created.id, {
    id: "original-reply",
    role: "agent",
    text: "Earlier answer",
    createdAt: created.createdAt,
  });
  const child = sessionSpawnFixture();
  const runner = createSessionRunner({
    agents,
    sessions,
    projects: { list: async () => [project] },
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    workspace: await sessions.ensureWorkspace(),
    spawn: child.start,
    kill: vi.fn<typeof process.kill>(() => true),
    platform,
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const send = async (id: string | null = null, input: Partial<SessionInput> = {}) => {
    const result = await runner.send(
      id,
      { agentId: agent.id, projectId: project.id, text: "New prompt", ...input },
      (event) => events.push(event),
    );
    if (!("sessionId" in result)) throw new Error("Unsupported fixture");
    return result.sessionId;
  };
  const spawned = (count = 1) => vi.waitFor(() => expect(child.start).toHaveBeenCalledTimes(count));
  async function finish(reply = "New answer") {
    if (backend === "claude")
      child.line({ type: "result", subtype: "success", result: reply, session_id: "thread" });
    else if (backend === "codex") {
      child.line({ type: "thread.started", thread_id: "thread" });
      child.line({ type: "item.completed", item: { type: "agent_message", text: reply } });
      child.line({ type: "turn.completed" });
    } else {
      child.line({ type: "init", session_id: "thread" });
      child.line({ type: "message", role: "assistant", content: reply });
      child.line({ type: "result", status: "success" });
    }
    await vi.waitFor(() => expect(runner.busy()).toBe(false));
  }
  const input = (index: number) => (child.children[index].stdin as PassThrough).read()?.toString();
  const base = agentPrompt(agent) + "\n\n" + projectContext(project);
  const argument =
    backend === "codex"
      ? (value: string) => `developer_instructions=${tomlString(value)}`
      : (value: string) => value;
  const prompt = (index: number) => {
    const args = child.start.mock.calls[index][1];
    return backend === "codex"
      ? args.find((arg) => arg.startsWith("developer_instructions="))!
      : args[args.indexOf("--system-prompt") + 1];
  };
  return {
    ...child,
    agent,
    agents,
    project,
    sessions,
    original,
    runner,
    events,
    send,
    spawned,
    finish,
    input,
    base,
    argument,
    prompt,
  };
}

it.each(["claude", "codex", "gemini"] as const)(
  "snapshots in the first write and preserves %s continuation instructions after edit and deletion",
  async (backend) => {
    const f = await fixture(backend);
    const write = vi.spyOn(fs, "writeFile");
    const id = await f.send(null, { continueFrom: f.original.id });
    const previous = {
      sessionId: f.original.id,
      title: f.original.title,
      context: continuationContext(f.original),
    };
    expect(JSON.parse(write.mock.calls[0][1] as string)).toMatchObject({
      id,
      continuedFrom: previous,
      agentId: f.agent.id,
      projectId: f.project.id,
    });
    expect((await f.sessions.get(id)).continuedFrom).toEqual(previous);
    expect((await f.sessions.list()).map((item) => item.id)).toContain(id);
    const block = continuationBlock(previous.context, previous.title);
    const expected = memoryBlock("Memory fact") + block + f.base;
    for (let index = 0; index < 3; index++) {
      if (index === 1)
        await fs.writeFile(
          join(root, "sessions", f.original.id, "session.json"),
          JSON.stringify({ ...f.original, title: "Edited title", messages: [] }),
        );
      if (index === 2) await fs.rm(join(root, "sessions", f.original.id), { recursive: true });
      if (index) await f.send(id, { text: `Follow-up ${index}` });
      await f.spawned(index + 1);
      if (backend === "gemini") {
        expect(f.input(index)).toBe(
          index
            ? `Follow-up ${index}`
            : `<agent_instructions>\n${expected}\n</agent_instructions>\n\nNew prompt`,
        );
      } else expect(f.prompt(index)).toBe(f.argument(expected));
      await f.finish();
      expect((await f.sessions.get(id)).continuedFrom).toEqual(previous);
    }
  },
);

it.each(["missing", "malformed", "unreadable"])(
  "refuses a %s original before writing or spawning",
  async (condition) => {
    const f = await fixture();
    if (condition === "malformed")
      await fs.writeFile(join(root, "sessions", f.original.id, "session.json"), "{");
    if (condition === "unreadable")
      vi.spyOn(f.sessions, "get").mockRejectedValueOnce(new Error("private failure"));
    const create = vi.spyOn(f.sessions, "create");
    const before = await fs.readdir(join(root, "sessions"));
    await expect(
      f.send(null, { continueFrom: condition === "missing" ? "missing" : f.original.id }),
    ).rejects.toMatchObject({ code: "continuationUnavailable" });
    expect(create).not.toHaveBeenCalled();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
    expect(await fs.readdir(join(root, "sessions"))).toEqual(before);
    expect(f.runner.busy()).toBe(false);
  },
);

it("rejects continueFrom on existing sessions even while busy, without appending", async () => {
  const f = await fixture();
  const id = await f.send();
  await f.spawned();
  const before = await f.sessions.get(id);
  await expect(f.send(id, { continueFrom: f.original.id })).rejects.toMatchObject({
    code: "invalid",
  });
  await f.finish();
  const completed = await f.sessions.get(id);
  await expect(f.send(id, { continueFrom: f.original.id })).rejects.toMatchObject({
    code: "invalid",
  });
  expect(await f.sessions.get(id)).toEqual(completed);
  expect(completed.messages.filter((message) => message.role === "user")).toEqual(before.messages);
  expect(f.start).toHaveBeenCalledOnce();
});

it.each(["claude", "codex", "gemini"] as const)(
  "keeps the exact previous %s prompt without a continuation and omits the block on hidden memory updates",
  async (backend) => {
    const f = await fixture(backend);
    const expected = memoryBlock("Memory fact") + f.base;
    await f.send();
    await f.spawned();
    if (backend === "gemini")
      expect(f.input(0)).toBe(
        `<agent_instructions>\n${expected}\n</agent_instructions>\n\nNew prompt`,
      );
    else expect(f.prompt(0)).toBe(f.argument(expected));
    await f.finish();
    const id = await f.send(null, { continueFrom: f.original.id });
    await f.spawned(2);
    await f.finish();
    const updating = f.runner.updateMemory(id);
    await f.spawned(3);
    if (backend === "gemini") expect(f.input(2)).not.toContain("<previous-session>");
    else expect(f.prompt(2)).toBe(f.argument(expected));
    await f.finish("NOTHING_NEW");
    await updating;
    expect(f.agents.appendMemory).not.toHaveBeenCalled();
  },
);

it.each(["linux", "win32"] as const)(
  "fits the final Codex argument with a large snapshot and memory on %s",
  async (platform) => {
    const f = await fixture("codex", platform);
    const original = {
      ...f.original,
      messages: [
        { ...f.original.messages[0], text: "Earlier prompt" },
        { ...f.original.messages[1], text: '界😀"\\\n'.repeat(15_000) + "Newest reply" },
      ],
    };
    await fs.writeFile(
      join(root, "sessions", original.id, "session.json"),
      JSON.stringify(original),
    );
    const memory = "Memory 界😀\n".repeat(4000) + "Newest memory";
    f.agents.readMemory.mockResolvedValue({ text: memory, overLimit: false });
    const id = await f.send(null, { continueFrom: original.id });
    await f.spawned();
    const snapshot = (await f.sessions.get(id)).continuedFrom!;
    const block = fitContinuationBlock(
      snapshot.context,
      snapshot.title,
      f.base,
      platform,
      f.argument,
    );
    expect(f.prompt(0)).toBe(
      f.argument(fitMemoryPrompt(memory, block + f.base, platform, f.argument).prompt),
    );
    expect(
      platform === "win32" ? f.prompt(0).length : Buffer.byteLength(f.prompt(0)),
    ).toBeLessThanOrEqual(platform === "win32" ? 24_000 : 100_000);
    expect(f.prompt(0)).toContain("Newest reply");
    expect(f.prompt(0)).toContain("Newest memory");
    await f.finish();
    expect((await f.sessions.get(id)).continuedFrom).toEqual(snapshot);
  },
);

it.each(["linux", "win32"] as const)(
  "refuses to dispatch without continuation background when the harness exhausts the %s budget",
  async (platform) => {
    const f = await fixture("codex", platform);
    f.agent.harness.does = "h".repeat(platform === "win32" ? 24_000 : 100_000);
    const id = await f.send(null, { continueFrom: f.original.id });
    await vi.waitFor(() => expect(f.runner.busy()).toBe(false));
    expect(f.events.at(-1)).toEqual({ sessionId: id, type: "error", code: "continuationTooLarge" });
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.sessions.get(id)).continuedFrom?.context).toBe(continuationContext(f.original));
  },
);
