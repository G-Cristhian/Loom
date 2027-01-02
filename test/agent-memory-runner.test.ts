import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner } from "../src/session-runner.js";
import { BACKENDS, backendFor } from "../src/agents/agent-data.js";
import {
  MAX_AGENT_MEMORY,
  memoryBlock,
  memoryEntry,
  memoryRequest,
} from "../src/agents/agent-memory.js";
import { agentPrompt } from "../src/agents/agent-prompt.js";
import { MAX_SESSION_MESSAGES, type SessionEvent } from "../src/sessions/session.js";
import { tomlString } from "../src/sessions/codex-session.js";
import { S } from "../src/strings.js";
import { agentInput, deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-memory-runner-"));
});
afterEach(async () => {
  for (const runner of runners.splice(0)) runner.stopAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function fixture(
  backend: "claude" | "codex" | "gemini" = "claude",
  enabled = true,
  platform: NodeJS.Platform = "linux",
) {
  const agents = new AgentFileStore(root, fakeKeychain(), root);
  await agents.initialize();
  const input = draft();
  input.backend = backendFor(backend, BACKENDS[backend].models[0].id);
  input.memory.enabled = enabled;
  input.memory.seed = "Earlier fact";
  input.memory.categories.domain = true;
  const agent = await agents.save(input);
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const created = await sessions.create({
    agentId: agent.id,
    agentName: agent.identity.name,
    agentBackend: backend,
    text: "Session fact",
  });
  await sessions.setCliSessionId(created.id, "existing-thread");
  const session = await sessions.get(created.id);
  const claude = claudeFixture();
  const codex = codexFixture();
  const gemini = geminiFixture();
  await gemini.key.save("fixture-key");
  vi.spyOn(claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  vi.spyOn(codex.cli, "status").mockResolvedValue({ installed: true, signedIn: true });
  const child = sessionSpawnFixture();
  const kill = vi.fn<typeof process.kill>(() => true);
  const runner = createSessionRunner({
    agents,
    sessions,
    projects: { list: async () => [] },
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    workspace: await sessions.ensureWorkspace(),
    spawn: child.start,
    kill,
    platform,
  });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const emit = (event: SessionEvent) => events.push(event);
  const spawned = (count = 1) => vi.waitFor(() => expect(child.start).toHaveBeenCalledTimes(count));
  const done = (count = 1) =>
    vi.waitFor(() =>
      expect(
        events.filter((event) => event.type === "done" || event.type === "error"),
      ).toHaveLength(count),
    );
  const finish = (reply = "- New fact.", failed = false, cliId = "existing-thread") => {
    const usage = { input_tokens: 12, output_tokens: 7 };
    if (backend === "claude")
      child.line({
        type: "result",
        subtype: failed ? "error" : "success",
        result: reply,
        session_id: cliId,
        usage,
      });
    else if (backend === "codex") {
      child.line({ type: "thread.started", thread_id: cliId });
      child.line({ type: "item.completed", item: { type: "agent_message", text: reply } });
      child.line({ type: failed ? "turn.failed" : "turn.completed", usage });
    } else {
      child.line({ type: "init", session_id: cliId });
      child.line({ type: "message", role: "assistant", content: reply });
      child.line({ type: "result", status: failed ? "error" : "success", stats: usage });
    }
  };
  const send = () => runner.send(session.id, { agentId: agent.id, text: "Next" }, emit);
  return {
    ...child,
    agent,
    agents,
    sessions,
    session,
    runner,
    kill,
    claude,
    codex,
    gemini,
    events,
    spawned,
    done,
    finish,
    send,
    path: join(root, "agents", agent.id, "memory.md"),
  };
}

for (const enabled of [true, false]) {
  it.each(["claude", "codex"] as const)(
    `puts current memory before the harness on every %s turn, enabled=${enabled}`,
    async (backend) => {
      const f = await fixture(backend, enabled);
      const read = vi.spyOn(f.agents, "readMemory");
      for (const [index, text] of ["Earlier fact", "Changed memory"].entries()) {
        if (index) await f.agents.saveMemory(f.agent.id, text);
        await f.send();
        await f.spawned(index + 1);
        const prompt = (enabled ? memoryBlock(text) : "") + agentPrompt(f.agent);
        expect(f.start.mock.calls[index][1]).toContain(
          backend === "claude" ? prompt : `developer_instructions=${tomlString(prompt)}`,
        );
        f.finish();
        await f.done(index + 1);
      }
      expect(read).toHaveBeenCalledTimes(enabled ? 2 : 0);
    },
  );
}

it("runs without memory if the memory file is unreadable", async () => {
  const f = await fixture();
  await fs.symlink(join(root, "missing-fixture"), f.path);
  await f.send();
  await f.spawned();
  expect(f.start.mock.calls[0][1]).toContain(agentPrompt(f.agent));
  f.finish();
  await f.done();
  expect(f.events.at(-1)?.type).toBe("done");
});

it.each(["claude", "codex", "gemini"] as const)(
  "runs a resumed hidden %s turn, writes memory and a lone notice, and records usage",
  async (backend) => {
    const f = await fixture(backend);
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date(2026, 0, 2, 3, 4);
    vi.setSystemTime(now);
    const record = vi.spyOn(f.sessions, "recordUsage");
    const append = vi.spyOn(f.sessions, "appendMessage");
    const emit = vi.spyOn(f.runner, "send");
    const pending = f.runner.updateMemory(f.session.id);
    await f.spawned();
    expect(f.runner.busy()).toBe(true);
    expect(f.start.mock.calls[0][1]).toContain("existing-thread");
    const raw = (f.children[0].stdin as PassThrough).read()?.toString();
    const request = backend === "claude" ? JSON.parse(raw).message.content : raw;
    expect(request).toBe(memoryRequest(f.agent.memory.categories));
    f.finish("  - New fact. \n");
    expect(await pending).toEqual({ outcome: "updated" });
    const saved = await f.sessions.get(f.session.id);
    expect(saved.messages).toEqual([
      ...f.session.messages,
      expect.objectContaining({ role: "notice", text: S.memory.outcomes.updated }),
    ]);
    expect(saved.usage).toMatchObject({
      tokensIn: 12,
      tokensOut: 7,
      model: backend === "codex" ? "gpt-6-astra" : f.agent.backend.model,
    });
    expect(record).toHaveBeenCalledOnce();
    expect(append).toHaveBeenCalledOnce();
    expect(await fs.readFile(f.path, "utf8")).toBe(
      "Earlier fact\n\n" + memoryEntry("- New fact.", now),
    );
    expect(f.events).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
    expect(f.runner.busy()).toBe(false);
  },
);

it("never publishes hidden streaming deltas, done, or error to a renderer subscriber", async () => {
  const f = await fixture();
  await f.send();
  await f.spawned();
  f.finish();
  await f.done();
  const events = structuredClone(f.events);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = f.runner.updateMemory(f.session.id);
  await f.spawned(2);
  f.line({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hidden partial" } },
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(f.events).toEqual(events);
  f.finish("Private final");
  await pending;
  expect(f.events).toEqual(events);
  expect((await f.sessions.get(f.session.id)).messages.map((message) => message.role)).toEqual([
    "user",
    "user",
    "agent",
    "notice",
  ]);
});

it.each(["", " \n", "NOTHING_NEW", "`nothing_new`."])(
  "leaves memory untouched and records usage and the nothing notice for %j",
  async (reply) => {
    const f = await fixture();
    const pending = f.runner.updateMemory(f.session.id);
    await f.spawned();
    f.finish(reply);
    expect(await pending).toEqual({ outcome: "nothing" });
    await expect(fs.stat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
    const saved = await f.sessions.get(f.session.id);
    expect(saved.messages).toEqual([
      ...f.session.messages,
      expect.objectContaining({ role: "notice", text: S.memory.outcomes.nothing }),
    ]);
    expect(saved.usage?.tokensIn).toBe(12);
  },
);

it("reports full without replacing memory and appends the full notice", async () => {
  const f = await fixture();
  await f.agents.saveMemory(f.agent.id, "x".repeat(MAX_AGENT_MEMORY));
  const pending = f.runner.updateMemory(f.session.id);
  await f.spawned();
  f.finish();
  expect(await pending).toEqual({ outcome: "full" });
  expect(await fs.readFile(f.path, "utf8")).toBe("x".repeat(MAX_AGENT_MEMORY));
  const saved = await f.sessions.get(f.session.id);
  expect(saved.messages).toEqual([
    ...f.session.messages,
    expect.objectContaining({ role: "notice", text: S.memory.outcomes.full }),
  ]);
  expect(saved.usage?.tokensOut).toBe(7);
});

it("saves a changed CLI id with usage once and supports repeated updates", async () => {
  const f = await fixture();
  const combined = vi.spyOn(f.sessions, "setCliSessionId");
  const record = vi.spyOn(f.sessions, "recordUsage");
  const pending = f.runner.updateMemory(f.session.id);
  await f.spawned();
  f.finish("First", false, "new-thread");
  await pending;
  expect(combined).toHaveBeenCalledExactlyOnceWith(
    f.session.id,
    "new-thread",
    expect.objectContaining({ tokensIn: 12, tokensOut: 7 }),
  );
  expect(record).not.toHaveBeenCalled();
  const again = f.runner.updateMemory(f.session.id);
  await f.spawned(2);
  expect(f.start.mock.calls[1][1]).toContain("new-thread");
  f.finish("Second", false, "new-thread");
  await again;
  expect((await f.sessions.get(f.session.id)).usage).toMatchObject({ tokensIn: 24, tokensOut: 14 });
  expect(await fs.readFile(f.path, "utf8")).toContain("First\n\n## ");
  expect((await f.sessions.get(f.session.id)).messages).toHaveLength(3);
});

it("rejects updates during normal turns and rejects sends and other updates during memory turns", async () => {
  const f = await fixture();
  await f.send();
  await f.spawned();
  await expect(f.runner.updateMemory(f.session.id)).rejects.toMatchObject({ code: "busy" });
  f.finish();
  await f.done();
  const pending = f.runner.updateMemory(f.session.id);
  await f.spawned(2);
  await expect(f.runner.updateMemory(f.session.id)).rejects.toMatchObject({ code: "busy" });
  const before = (await f.sessions.get(f.session.id)).messages;
  await f.send();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "busy" });
  expect((await f.sessions.get(f.session.id)).messages).toEqual(before);
  f.finish();
  await pending;
});

it("holds the busy slot throughout validation and memory persistence", async () => {
  const f = await fixture();
  const list = deferred<Awaited<ReturnType<typeof f.agents.list>>>();
  vi.spyOn(f.agents, "list").mockReturnValueOnce(list.promise);
  const append = deferred<"added">();
  vi.spyOn(f.agents, "appendMemory").mockReturnValueOnce(append.promise);
  const pending = f.runner.updateMemory(f.session.id);
  await expect(f.runner.updateMemory(f.session.id)).rejects.toMatchObject({ code: "busy" });
  list.resolve([f.agent]);
  await f.spawned();
  f.finish();
  await vi.waitFor(() => expect(f.agents.appendMemory).toHaveBeenCalled());
  await expect(f.runner.updateMemory(f.session.id)).rejects.toMatchObject({ code: "busy" });
  append.resolve("added");
  await pending;
  expect(f.runner.busy()).toBe(false);
});

it.each(["off", "missing agent", "missing CLI id", "limit", "missing session", "invalid id"])(
  "rejects the %s precondition without a CLI call or memory write",
  async (condition) => {
    const f = await fixture();
    if (condition === "off")
      await f.agents.save({
        ...agentInput(f.agent),
        memory: { ...f.agent.memory, enabled: false },
      });
    if (condition === "missing agent") await f.agents.delete(f.agent.id);
    const session = { ...f.session };
    if (condition === "missing CLI id") delete session.cliSessionId;
    if (condition === "limit")
      session.messages = Array.from({ length: MAX_SESSION_MESSAGES - 2 }, (_, index) => ({
        ...f.session.messages[0],
        id: `message-${index}`,
      }));
    await fs.writeFile(join(root, "sessions", session.id, "session.json"), JSON.stringify(session));
    await expect(
      f.runner.updateMemory(
        condition === "missing session"
          ? "missing"
          : condition === "invalid id"
            ? "../bad"
            : session.id,
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(f.start).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
    expect(f.runner.busy()).toBe(false);
    expect(await f.sessions.get(session.id)).toEqual(session);
    await expect(fs.stat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each(["claude", "codex", "gemini"] as const)(
  "rejects a failed %s hidden turn without appending a reply, notice or memory",
  async (backend) => {
    const f = await fixture(backend);
    const pending = f.runner.updateMemory(f.session.id);
    const rejected = expect(pending).rejects.toMatchObject({ code: "failed" });
    await f.spawned();
    f.finish("Private partial reply", true);
    await rejected;
    const saved = await f.sessions.get(f.session.id);
    expect(saved.messages).toEqual(f.session.messages);
    expect(saved.usage?.tokensIn).toBe(12);
    expect(f.events).toEqual([]);
    await expect(fs.stat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each(["notInstalled", "notConnected", "unsupported"] as const)(
  "rejects %s with the normal error code",
  async (code) => {
    const f = await fixture();
    if (code === "unsupported")
      await f.agents.save({
        ...agentInput(f.agent),
        backend: backendFor("codex", BACKENDS.codex.models[0].id),
      });
    else
      vi.mocked(f.claude.cli.status).mockResolvedValue({
        installed: code !== "notInstalled",
        signedIn: false,
        tokenSaved: false,
      });
    await expect(f.runner.updateMemory(f.session.id)).rejects.toMatchObject({ code });
    expect(f.start).not.toHaveBeenCalled();
    expect((await f.sessions.get(f.session.id)).messages).toEqual(f.session.messages);
  },
);

it.each(["timeout", "stopAll"])(
  "stops hidden turns on %s without messages or events",
  async (reason) => {
    const f = await fixture();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = f.runner.updateMemory(f.session.id);
    const rejected = expect(pending).rejects.toMatchObject({
      code: reason === "timeout" ? "timeout" : "failed",
    });
    await f.spawned();
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(600_000);
    else f.runner.stopAll();
    await rejected;
    expect(f.kill).toHaveBeenCalledWith(-f.children[0].pid!, "SIGKILL");
    expect((await f.sessions.get(f.session.id)).messages).toEqual(f.session.messages);
    expect(f.events).toEqual([]);
    expect(f.runner.busy()).toBe(false);
    await expect(fs.stat(f.path)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("stops a hidden turn while availability is pending and never spawns it later", async () => {
  const f = await fixture();
  const status = deferred<Awaited<ReturnType<typeof f.claude.cli.status>>>();
  vi.mocked(f.claude.cli.status).mockReturnValueOnce(status.promise);
  const pending = f.runner.updateMemory(f.session.id);
  const rejected = expect(pending).rejects.toMatchObject({ code: "failed" });
  await vi.waitFor(() => expect(f.claude.cli.status).toHaveBeenCalled());
  f.runner.stopAll();
  await rejected;
  status.resolve({ installed: true, signedIn: true, tokenSaved: false });
  await vi.waitFor(() => expect(f.runner.busy()).toBe(false));
  expect(f.start).not.toHaveBeenCalled();
});

for (const backend of ["claude", "codex", "gemini"] as const) {
  it.each(["linux", "win32"] as const)(
    `bounds the full ${backend} prompt argument on %s and keeps the newest entry`,
    async (platform) => {
      const f = await fixture(backend, true, platform);
      if (backend === "gemini")
        vi.spyOn(f.sessions, "appendUserMessage").mockResolvedValue({
          ...f.session,
          cliSessionId: undefined,
        });
      const text = ("界".repeat(97) + "😀\n").repeat(450) + "Newest entry";
      await f.agents.saveMemory(f.agent.id, text);
      await f.send();
      await f.spawned();
      const arg =
        backend === "gemini"
          ? (f.children[0].stdin as PassThrough)
              .read()
              .toString()
              .split("<agent_instructions>\n")[1]
              .split("\n</agent_instructions>")[0]
          : f.start.mock.calls[0][1].find((value) => value.includes("<memory>"))!;
      expect(arg).toBeDefined();
      expect(
        platform === "win32" ? arg.length : Buffer.byteLength(arg, "utf8"),
      ).toBeLessThanOrEqual(platform === "win32" ? 24_000 : 100_000);
      expect(arg).toContain("Newest entry");
      expect(arg).toContain(S.memory.leftOut);
      expect(Buffer.from(arg).toString("utf8")).toBe(arg);
      f.finish();
      await f.done();
    },
  );
}

it("omits memory when the harness alone exceeds the prompt budget", async () => {
  const f = await fixture("claude", true, "win32");
  const agent = structuredClone(f.agent);
  for (const key of Object.keys(agent.harness) as (keyof typeof agent.harness)[])
    agent.harness[key] = "x".repeat(6000);
  vi.spyOn(f.agents, "list").mockResolvedValue([agent]);
  await f.send();
  await f.spawned();
  expect(f.start.mock.calls[0][1]).toContain(agentPrompt(agent));
  expect(f.start.mock.calls[0][1].join(" ")).not.toContain("<memory>");
  f.finish();
  await f.done();
});

it.each(["updated", "nothing", "full"] as const)(
  "returns %s even when the session notice cannot be saved",
  async (outcome) => {
    const f = await fixture();
    if (outcome === "full") await f.agents.saveMemory(f.agent.id, "x".repeat(MAX_AGENT_MEMORY));
    const append = vi.spyOn(f.agents, "appendMemory");
    vi.spyOn(f.sessions, "appendMessage").mockRejectedValue(new Error("Fixture notice failure"));
    const pending = f.runner.updateMemory(f.session.id);
    await f.spawned();
    f.finish(outcome === "nothing" ? "NOTHING_NEW" : "New fact");
    expect(await pending).toEqual({ outcome });
    expect(append).toHaveBeenCalledTimes(outcome === "nothing" ? 0 : 1);
    if (outcome === "updated")
      expect((await f.agents.readMemory(f.agent.id)).text).toContain("New fact");
    expect(f.runner.busy()).toBe(false);
  },
);

it("appends streamed hidden text when the final result is empty", async () => {
  const f = await fixture();
  const pending = f.runner.updateMemory(f.session.id);
  await f.spawned();
  f.line({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "- Streamed fact" } },
  });
  f.finish("");
  expect(await pending).toEqual({ outcome: "updated" });
  expect((await f.agents.readMemory(f.agent.id)).text).toContain("- Streamed fact");
});

it.each(["linux", "win32"] as const)(
  "includes Codex argument escaping in the %s budget",
  async (platform) => {
    const f = await fixture("codex", true, platform);
    await f.agents.saveMemory(f.agent.id, '\"\u007f\\\n'.repeat(12_000) + "Newest entry");
    await f.send();
    await f.spawned();
    const arg = f.start.mock.calls[0][1].find((value) =>
      value.startsWith("developer_instructions="),
    )!;
    expect(platform === "win32" ? arg.length : Buffer.byteLength(arg, "utf8")).toBeLessThanOrEqual(
      platform === "win32" ? 24_000 : 100_000,
    );
    expect(arg).toContain("Newest entry");
    expect(arg).toContain(S.memory.leftOut);
    f.finish();
    await f.done();
  },
);
