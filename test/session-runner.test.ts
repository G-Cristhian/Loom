import type { PassThrough } from "node:stream";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { createSessionRunner, tomlString } from "../src/session-runner.js";
import { harnessToConfig } from "../src/agents/harness-config.js";
import { projectContext } from "../src/projects/context.js";
import type { SavedProject } from "../src/projects/project.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { savedAgent, deferred } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, fakeToken, sessionSpawnFixture } from "./cli-fixtures.js";

let root: string;
const runners: ReturnType<typeof createSessionRunner>[] = [];
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-turn-")); });
afterEach(async () => {
  runners.splice(0).forEach((runner) => runner.stopAll());
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(backend: "claude" | "codex" | "gpt" = "claude") {
  const claude = claudeFixture();
  const codex = codexFixture();
  vi.spyOn(claude.cli, "status").mockResolvedValue({ installed: true, signedIn: true, tokenSaved: false });
  vi.spyOn(codex.cli, "status").mockResolvedValue({ installed: true, signedIn: true, method: "chatgpt" });
  const agent = savedAgent({ backend: { id: backend, model: "model-id" } });
  const agents = { list: vi.fn(async () => [agent]) };
  const projects = { list: vi.fn(async (): Promise<SavedProject[]> => []) };
  const sessions = new SessionFileStore(root); await sessions.initialize();
  const child = sessionSpawnFixture();
  const workspace = join(root, "session-workspace");
  const runner = createSessionRunner({ claudeCli: claude.cli, codexCli: codex.cli, agents, projects, sessions, workspace, spawn: child.start, timeoutMs: 600_000 });
  runners.push(runner);
  const events: SessionEvent[] = [];
  const emit = (event: SessionEvent) => { events.push(event); };
  const send = (id: string | null = null, text = "Hello", projectId?: string) => runner.send(id, { agentId: agent.id, text, ...(projectId ? { projectId } : {}) }, emit);
  const spawned = (count = 1) => vi.waitFor(() => expect(child.start).toHaveBeenCalledTimes(count));
  const done = (count = 1) => vi.waitFor(() => expect(events.filter((event) => event.type === "done" || event.type === "error")).toHaveLength(count));
  const result = (text = "Answer") => child.line({ type: "result", subtype: "success", is_error: false, result: text, session_id: "claude-thread" });
  const delta = (text = "Part") => child.line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  return { ...child, agent, agents, projects, sessions, workspace, runner, claude, codex, events, emit, send, spawned, done, result, delta };
}
it("saves before returning, uses exact restricted Claude args and shared PATH, writes JSON lines, streams and persists the final reply", async () => {
  const f = await fixture();
  const { sessionId } = await f.send();
  expect((await f.sessions.get(sessionId)).messages[0].text).toBe("Hello");
  await f.spawned();
  expect(f.start.mock.calls[0]).toEqual(["/fake/bin/claude", ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--include-partial-messages", "--system-prompt", harnessToConfig(f.agent.harness), "--model", "model-id", "--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep"],
    { cwd: f.workspace, env: expect.objectContaining({ PATH: expect.stringContaining("/fake/bin"), KEEP: "kept" }), shell: false, stdio: ["pipe", "pipe", "ignore"] }]);
  const args = f.start.mock.calls[0][1];
  for (const forbidden of ["--allowedTools", "--permission-mode", "--dangerously-skip-permissions", "--add-dir"]) expect(args).not.toContain(forbidden);
  expect(f.start.mock.calls[0][2].env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  expect((f.children[0].stdin as PassThrough).read()?.toString()).toBe(JSON.stringify({ type: "user", message: { role: "user", content: "Hello" } }) + "\n");
  f.line({ type: "unknown", session_id: "ignored-thread" });
  f.line({ type: "system", subtype: "init", session_id: "claude-thread" });
  f.delta("Hello "); f.delta("there");
  f.line({ type: "assistant", message: { content: [{ type: "text", text: "Ignored duplicate" }] } });
  f.result("Final answer"); await f.done();
  expect(f.events).toEqual([{ sessionId, type: "started" }, { sessionId, type: "delta", text: "Hello " }, { sessionId, type: "delta", text: "there" },
    { sessionId, type: "done", message: expect.objectContaining({ role: "agent", text: "Final answer" }) }]);
  expect((await f.sessions.get(sessionId)).cliSessionId).toBe("claude-thread");
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Final answer");
});
it("reuses Claude between messages and resumes after exit and after a restart", async () => {
  const f = await fixture();
  const { sessionId } = await f.send(); await f.spawned(); f.result(); await f.done();
  await f.send(sessionId, "Second");
  await vi.waitFor(() => expect((f.children[0].stdin as PassThrough).read()?.toString()).toContain('"content":"Second"'));
  expect(f.start).toHaveBeenCalledTimes(1);
  f.result(); await f.done(2);
  f.children[0].emit("exit", 0); f.children[0].emit("close", 0);
  await f.send(sessionId, "Third"); await f.spawned(2);
  expect(f.start.mock.calls[1][1].slice(-2)).toEqual(["--resume", "claude-thread"]);
  f.result(); await f.done(3);
  f.runner.stopAll();
  const runner = createSessionRunner({ claudeCli: f.claude.cli, codexCli: f.codex.cli, agents: f.agents, projects: f.projects, sessions: f.sessions, workspace: f.workspace, spawn: f.start });
  runners.push(runner);
  await runner.send(sessionId, { agentId: "ada", text: "Restart" }, f.emit); await f.spawned(3);
  expect(f.start.mock.calls[2][1].slice(-2)).toEqual(["--resume", "claude-thread"]);
  f.result(); await f.done(4);
});
it("uses the saved Claude token even when the CLI is signed out", async () => {
  const f = await fixture(); await f.claude.cli.saveToken(fakeToken);
  vi.mocked(f.claude.cli.status).mockResolvedValue({ installed: true, signedIn: false, tokenSaved: true });
  await f.send(); await f.spawned();
  expect(f.start.mock.calls[0][2].env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(fakeToken);
  f.result(); await f.done();
});
it("uses exact Codex first and resume arguments, TOML instructions, stdin prompts, and the last completed agent message", async () => {
  const f = await fixture("codex");
  f.agent.harness.does = 'Quotes " and \\ paths\nNew line\tTab\u0001';
  const { sessionId } = await f.send(null, "Private message"); await f.spawned();
  const instructions = `developer_instructions=${tomlString(harnessToConfig(f.agent.harness))}`;
  expect(tomlString('a"\\\n\t\r\u0001\u007f')).toBe('"a\\"\\\\\\n\\t\\r\\u0001\\u007f"');
  expect(f.start.mock.calls[0][1]).toEqual(["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ignore-user-config", "-C", f.workspace,
    "-m", "model-id", "-c", instructions, "-"]);
  expect(f.start.mock.calls[0][1].join(" ")).not.toContain("Private message");
  expect(f.start.mock.calls[0][2]).toMatchObject({ cwd: f.workspace, shell: false, stdio: ["pipe", "pipe", "ignore"] });
  expect(f.start.mock.calls[0][2].env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
  expect((f.children[0].stdin as PassThrough).read()?.toString()).toBe("Private message");
  f.line({ type: "thread.started", thread_id: "codex-thread" }); f.line({ type: "turn.started" });
  f.line({ type: "item.updated", item: { type: "agent_message", text: "Not complete" } });
  f.line({ type: "item.completed", item: { type: "command_execution", text: "Ignored" } });
  f.line({ type: "item.completed", item: { type: "agent_message", text: "First" } });
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Last" } });
  f.line({ type: "turn.completed" }); await f.done();
  expect((await f.sessions.get(sessionId)).cliSessionId).toBe("codex-thread");
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Last");
  expect(f.events.filter((event) => event.type === "delta")).toEqual([{ sessionId, type: "delta", text: "First" }, { sessionId, type: "delta", text: "Last" }]);
  f.children[0].emit("close", 0);
  await f.send(sessionId, "Again"); await f.spawned(2);
  expect(f.start.mock.calls[1][1]).toEqual(["exec", "resume", "--json", "--skip-git-repo-check", "--ignore-user-config", "-c", 'sandbox_mode="read-only"',
    "-m", "model-id", "-c", instructions, "codex-thread", "-"]);
  expect(f.start.mock.calls[1][2].cwd).toBe(f.workspace);
  f.line({ type: "item.completed", item: { type: "agent_message", text: "Again" } }); f.line({ type: "turn.completed" }); await f.done(2);
});
it.each(["claude", "codex"] as const)("%s checks availability and connection without spawning or saving an agent message", async (backend) => {
  const f = await fixture(backend);
  const cli = backend === "claude" ? f.claude.cli : f.codex.cli;
  vi.mocked(cli.status).mockResolvedValue({ installed: false, signedIn: false, tokenSaved: false });
  const one = await f.send(); await f.done();
  expect(f.events.at(-1)).toEqual({ sessionId: one.sessionId, type: "error", code: "notInstalled" });
  vi.mocked(cli.status).mockResolvedValue({ installed: true, signedIn: false, tokenSaved: false });
  const two = await f.send(); await f.done(2);
  expect(f.events.at(-1)).toEqual({ sessionId: two.sessionId, type: "error", code: "notConnected" });
  expect(f.start).not.toHaveBeenCalled();
  expect((await f.sessions.get(one.sessionId)).messages).toHaveLength(1);
  expect((await f.sessions.get(two.sessionId)).messages).toHaveLength(1);
});
it("rejects GPT without creating an unsupported saved session", async () => {
  const f = await fixture("gpt"); await f.send(); await f.done();
  expect(f.events.at(-1)).toMatchObject({ type: "error", code: "unsupported" });
  expect(await f.sessions.list()).toEqual([]); expect(f.start).not.toHaveBeenCalled();
});
it.each(["claude", "codex"] as const)("%s rejects overlapping sends before appending another user message", async (backend) => {
  const f = await fixture(backend);
  const { sessionId } = await f.send(); await f.spawned();
  await f.send(sessionId, "Concurrent");
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "busy" });
  expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
  if (backend === "claude") f.result();
  else { f.line({ type: "item.completed", item: { type: "agent_message", text: "Answer" } }); f.line({ type: "turn.completed" }); }
  await f.done(2);
});
it.each(["claude", "codex"] as const)("%s times out, kills the child, persists a partial reply, and allows a later turn", async (backend) => {
  const f = await fixture(backend);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { sessionId } = await f.send(); await f.spawned();
  if (backend === "claude") f.delta(); else f.line({ type: "item.completed", item: { type: "agent_message", text: "Part" } });
  await vi.advanceTimersByTimeAsync(600_000); await f.done();
  expect(f.children[0].kill).toHaveBeenCalledWith("SIGKILL");
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "timeout" });
  expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({ text: "Part", failed: true });
  await f.send(sessionId); await f.spawned(2);
  if (backend === "claude") f.result(); else { f.line({ type: "item.completed", item: { type: "agent_message", text: "OK" } }); f.line({ type: "turn.completed" }); }
  await f.done(2);
});
it.each(["claude", "codex"] as const)("%s skips malformed and overlong lines, handles UTF-8 chunks, and never returns raw failures", async (backend) => {
  const f = await fixture(backend); const { sessionId } = await f.send(); await f.spawned();
  const stdout = f.children[0].stdout!;
  stdout.emit("data", Buffer.from("private raw output\nnull\n"));
  const overlong = JSON.stringify(backend === "claude" ? { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "x".repeat(1024 * 1024) } } }
    : { type: "item.completed", item: { type: "agent_message", text: "x".repeat(1024 * 1024) } });
  stdout.emit("data", Buffer.from(overlong.slice(0, 500_000))); stdout.emit("data", Buffer.from(overlong.slice(500_000) + "\n"));
  const event = backend === "claude" ? { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } } }
    : { type: "item.completed", item: { type: "agent_message", text: "你好" } };
  const buffer = Buffer.from(JSON.stringify(event) + "\n");
  for (const byte of buffer) stdout.emit("data", Buffer.from([byte]));
  f.line(backend === "claude" ? { type: "result", subtype: "error", is_error: true, result: "private raw error" }
    : { type: "turn.failed", error: { message: "private raw error" } });
  await f.done();
  expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({ text: "你好", failed: true });
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
  expect(JSON.stringify(f.events)).not.toContain("private");
});
it.each(["claude", "codex"] as const)("%s caps agent output at 200,000 characters", async (backend) => {
  const f = await fixture(backend); const { sessionId } = await f.send(); await f.spawned();
  if (backend === "claude") { f.delta("x".repeat(200_010)); f.delta("extra"); f.result("z".repeat(200_010)); }
  else { f.line({ type: "item.completed", item: { type: "agent_message", text: "z".repeat(200_010) } }); f.line({ type: "turn.completed" }); }
  await f.done();
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toHaveLength(200_000);
  expect(f.events.filter((event) => event.type === "delta").every((event) => event.text.length <= 200_000)).toBe(true);
});
it.each(["directory", "relative", "missing", "file", "deleted"])("builds project context and uses the correct cwd for a %s localPath", async (kind) => {
  const f = await fixture();
  const directory = join(root, "project"); await fs.mkdir(directory);
  const file = join(root, "file"); await fs.writeFile(file, "");
  const project: SavedProject = { id: "project", name: "App", type: "code", localPath: kind === "directory" ? directory : kind === "file" ? file : kind === "relative" ? "relative" : join(root, "missing"),
    createdAt: new Date().toISOString(), additionalContext: "Context", agents: [] };
  f.projects.list.mockResolvedValue(kind === "deleted" ? [] : [project]);
  await f.send(null, "Hello", "project"); await f.spawned();
  expect(f.start.mock.calls[0][2].cwd).toBe(kind === "directory" ? directory : f.workspace);
  expect(f.start.mock.calls[0][1][8]).toBe(harnessToConfig(f.agent.harness) + (kind === "deleted" ? "" : "\n\n" + projectContext(project)));
  f.result(); await f.done();
});
it("does not spawn if stopped while an availability check is pending", async () => {
  const f = await fixture(); const check = deferred<{ installed: boolean; signedIn: boolean; tokenSaved: boolean }>();
  vi.mocked(f.claude.cli.status).mockReturnValue(check.promise);
  await f.send(); f.runner.stopAll();
  check.resolve({ installed: true, signedIn: true, tokenSaved: false }); await f.done();
  expect(f.start).not.toHaveBeenCalled();
});
it("stopAll kills idle Claude and active Codex children", async () => {
  const f = await fixture();
  await f.send(); await f.spawned(); f.result(); await f.done();
  f.agent.backend = { id: "codex", model: "model-id" };
  await f.send(); await f.spawned(2);
  f.runner.stopAll(); await f.done(2);
  for (const child of f.children) expect(child.kill).toHaveBeenCalledWith("SIGKILL");
});
it("handles spawn errors without returning private output", async () => {
  const f = await fixture(); f.start.mockImplementation(() => { throw new Error("private output"); });
  await f.send(); await f.done(); expect(f.events.at(-1)).toMatchObject({ type: "error", code: "failed" });
  expect(JSON.stringify(f.events)).not.toContain("private");
});
it("uses joined Claude deltas when the result has no text", async () => {
  const f = await fixture(); const { sessionId } = await f.send(); await f.spawned();
  f.delta("One "); f.delta("two"); f.line({ type: "result", subtype: "success", is_error: false }); await f.done();
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("One two");
});
it("handles a Codex error event without exposing its raw message", async () => {
  const f = await fixture("codex"); const { sessionId } = await f.send(); await f.spawned();
  f.line({ type: "error", message: "private output" }); await f.done();
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
  expect((await f.sessions.get(sessionId)).messages).toHaveLength(1);
});
it.each(["claude", "codex"] as const)("%s drains the final stdout after exit before handling close", async (backend) => {
  const f = await fixture(backend); const { sessionId } = await f.send(); await f.spawned();
  f.children[0].emit("exit", 0);
  if (backend === "claude") f.result("Drained");
  else { f.line({ type: "item.completed", item: { type: "agent_message", text: "Drained" } }); f.line({ type: "turn.completed" }); }
  f.children[0].emit("close", 0); await f.done();
  expect(f.events.at(-1)).toMatchObject({ type: "done" });
  expect((await f.sessions.get(sessionId)).messages.at(-1)?.text).toBe("Drained");
});
it.each(["claude", "codex"] as const)("%s saves partial output if the process closes without completing the turn", async (backend) => {
  const f = await fixture(backend); const { sessionId } = await f.send(); await f.spawned();
  if (backend === "claude") f.delta(); else f.line({ type: "item.completed", item: { type: "agent_message", text: "Part" } });
  f.children[0].emit("exit", 1); f.children[0].emit("close", 1); await f.done();
  expect(f.events.at(-1)).toEqual({ sessionId, type: "error", code: "failed" });
  expect((await f.sessions.get(sessionId)).messages.at(-1)).toMatchObject({ text: "Part", failed: true });
});
it("locks existing sessions during validation and reserves a slot for the reply", async () => {
  const f = await fixture(); const saved = await f.sessions.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "First" });
  const list = deferred<ReturnType<typeof savedAgent>[]>(); f.agents.list.mockReturnValueOnce(list.promise);
  const pending = f.send(saved.id); await f.send(saved.id); expect(f.events.at(-1)).toMatchObject({ code: "busy" });
  list.resolve([f.agent]); await pending; await f.spawned(); f.result(); await f.done(2);
  const full = { ...await f.sessions.get(saved.id), messages: Array.from({ length: 999 }, (_, index) => ({ id: `message-${index}`, role: "user", text: "Hello", createdAt: saved.createdAt })) };
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(full));
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "invalid" });
  expect((await f.sessions.get(saved.id)).messages).toHaveLength(999);
});
it("does not let a caller switch a session's agent or project, or send to a deleted agent", async () => {
  const f = await fixture(); const saved = await f.sessions.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "First" });
  await expect(f.runner.send(saved.id, { agentId: "other", text: "Hi" }, f.emit)).rejects.toMatchObject({ code: "invalid" });
  await expect(f.send(saved.id, "Hi", "other-project")).rejects.toMatchObject({ code: "invalid" });
  f.agents.list.mockResolvedValue([]);
  await expect(f.send(saved.id)).rejects.toMatchObject({ code: "invalid" });
  expect((await f.sessions.get(saved.id)).messages).toHaveLength(1); expect(f.start).not.toHaveBeenCalled();
});
