import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { SessionFileStore } from "./session-files.js";
import type { ClaudeCli } from "./claude-cli.js";
import type { CodexCli } from "./codex-cli.js";
import { harnessToConfig } from "./agents/harness-config.js";
import { projectContext } from "./projects/context.js";
import { StorageError } from "./storage-result.js";
import { cliSessionId, MAX_REPLY_TEXT, MAX_SESSION_MESSAGES, sessionId, sessionInput,
  type Session, type SessionEvent, type SessionErrorCode, type SessionMessage } from "./sessions/session.js";

export type SessionChild = Pick<ChildProcess, "on" | "kill" | "stdin" | "stdout">;
export type SessionSpawn = (command: string, args: string[], options: SpawnOptions) => SessionChild;
type Emit = (event: SessionEvent) => void;
interface Turn {
  id: string; emit: Emit; text: string; ended: boolean; idWrite: Promise<void>;
  timer?: ReturnType<typeof setTimeout>; process?: Process; cliId?: string;
}
interface Process { child: SessionChild; sessionId: string; backend: "claude" | "codex"; turn?: Turn }

// JSON string escaping is also valid TOML basic-string escaping, except for DEL.
export function tomlString(text: string): string { return JSON.stringify(text).replace(/\u007f/g, "\\u007f"); }

/** Frame bytes before decoding so both the buffer and each JSON line are bounded. */
function readLines(child: SessionChild, consume: (line: string) => void) {
  let decoder = new StringDecoder("utf8");
  let pending = "";
  let bytes = 0;
  let skipping = false;
  child.stdout?.on("data", (data: Buffer | string) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      bytes += part.length;
      if (bytes > 1024 * 1024) { skipping = true; pending = ""; }
      if (!skipping) pending += decoder.write(part);
      if (newline < 0) break;
      if (!skipping) consume(pending + decoder.end());
      pending = ""; bytes = 0; skipping = false; decoder = new StringDecoder("utf8");
      start = newline + 1;
    }
  });
}

export function createSessionRunner(options: {
  claudeCli: Pick<ClaudeCli, "status" | "env" | "resolve">;
  codexCli: Pick<CodexCli, "status" | "resolve">;
  agents: Pick<AgentFileStore, "list">; projects: Pick<ProjectFileStore, "list">;
  sessions: SessionFileStore; workspace: string; spawn?: SessionSpawn; timeoutMs?: number;
}) {
  const start = options.spawn ?? spawn;
  const active = new Map<string, Turn>();
  const claudeChildren = new Map<string, Process>();
  const children = new Set<Process>();
  let stopped = false;
  const emit = (turn: Turn, event: SessionEvent) => {
    try { turn.emit(event); } catch { /* The window may have closed. */ }
  };
  function drop(process: Process) {
    children.delete(process);
    if (claudeChildren.get(process.sessionId) === process) claudeChildren.delete(process.sessionId);
  }
  function kill(process: Process) {
    drop(process);
    try { process.child.kill("SIGKILL"); } catch { /* No process details leave the runner. */ }
  }
  async function finish(turn: Turn, code?: SessionErrorCode, finalText?: string) {
    if (turn.ended) return;
    turn.ended = true;
    clearTimeout(turn.timer);
    if (turn.process) {
      turn.process.turn = undefined;
      if (code) kill(turn.process);
    }
    let message: SessionMessage | undefined;
    try {
      await turn.idWrite;
      const text = (code ? turn.text : finalText || turn.text).slice(0, MAX_REPLY_TEXT);
      if (text.trim()) {
        message = { id: randomUUID(), role: "agent", text, createdAt: new Date().toISOString(), ...(code ? { failed: true as const } : {}) };
        await options.sessions.appendMessage(turn.id, message);
      } else if (!code) code = "failed";
    } catch { code = "failed"; if (turn.process) kill(turn.process); }
    active.delete(turn.id);
    if (code) emit(turn, { sessionId: turn.id, type: "error", code });
    else if (message) emit(turn, { sessionId: turn.id, type: "done", message });
  }
  function remember(turn: Turn, value: unknown) {
    if (turn.cliId) return;
    let id: string;
    try { id = cliSessionId(value); } catch { return; }
    turn.cliId = id;
    // Queue ID persistence ahead of the final reply, including when both arrive in one chunk.
    turn.idWrite = turn.idWrite.then(() => options.sessions.setCliSessionId(turn.id, id));
    void turn.idWrite.catch(() => { void finish(turn, "failed"); });
  }
  function delta(turn: Turn, text: unknown, replace = false) {
    if (typeof text !== "string") return;
    const next = text.slice(0, replace ? MAX_REPLY_TEXT : MAX_REPLY_TEXT - turn.text.length);
    turn.text = replace ? next : turn.text + next;
    if (next) emit(turn, { sessionId: turn.id, type: "delta", text: next });
  }
  function line(process: Process, raw: string) {
    const turn = process.turn;
    if (!turn || turn.ended) return;
    let value;
    try { value = JSON.parse(raw); } catch { return; }
    if (!value || typeof value !== "object") return;
    if (process.backend === "claude") {
      if ((value.type === "system" && value.subtype === "init") || value.type === "result") remember(turn, value.session_id);
      if (value.type === "stream_event" && value.event?.type === "content_block_delta" && value.event.delta?.type === "text_delta") {
        delta(turn, value.event.delta.text);
      } else if (value.type === "result") {
        const failed = value.is_error === true || value.subtype !== "success";
        void finish(turn, failed ? "failed" : undefined, typeof value.result === "string" ? value.result : undefined);
      }
    } else {
      if (value.type === "thread.started") remember(turn, value.thread_id);
      else if (value.type === "item.completed" && value.item?.type === "agent_message") delta(turn, value.item.text, true);
      else if (value.type === "turn.completed") void finish(turn);
      else if (value.type === "turn.failed" || value.type === "error") void finish(turn, "failed");
    }
  }
  async function run(turn: Turn, session: Session, text: string) {
    try {
      const agent = (await options.agents.list()).find((item) => item.id === session.agentId);
      if (!agent) { await finish(turn, "failed"); return; }
      if (agent.backend.id === "gpt" || agent.backend.id !== session.agentBackend) { await finish(turn, "unsupported"); return; }
      const claude = agent.backend.id === "claude";
      const cli = claude ? options.claudeCli : options.codexCli;
      const status = await cli.status();
      if (turn.ended) return;
      if (!status.installed) { await finish(turn, "notInstalled"); return; }
      if (!status.signedIn && !(claude && "tokenSaved" in status && status.tokenSaved)) { await finish(turn, "notConnected"); return; }
      let process = claudeChildren.get(session.id);
      if (!process) {
        const project = session.projectId ? (await options.projects.list()).find((item) => item.id === session.projectId) : undefined;
        const prompt = harnessToConfig(agent.harness) + (project ? "\n\n" + projectContext(project) : "");
        let cwd = options.workspace;
        if (project?.localPath && isAbsolute(project.localPath) && (await fs.stat(project.localPath).catch(() => undefined))?.isDirectory()) cwd = project.localPath;
        if (cwd === options.workspace) {
          await fs.mkdir(cwd, { recursive: true });
          const info = await fs.lstat(cwd);
          if (!info.isDirectory() || info.isSymbolicLink()) throw new StorageError("storage");
        }
        const resolved = cli.resolve();
        if (!resolved) { await finish(turn, "notInstalled"); return; }
        const env = { ...resolved.env };
        delete env.CLAUDE_CODE_OAUTH_TOKEN;
        if (claude) Object.assign(env, await options.claudeCli.env());
        if (turn.ended || stopped) return;
        const args = claude ? ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
          "--system-prompt", prompt, "--model", agent.backend.model, "--restricted", "--strict-mcp-config", "--tools", "Read,Glob,Grep",
          ...(session.cliSessionId ? ["--resume", session.cliSessionId] : [])]
          : session.cliSessionId
            ? ["exec", "resume", "--json", "--skip-git-repo-check", "--ignore-user-config", "-c", 'sandbox_mode="read-only"', "-m", agent.backend.model,
              "-c", `developer_instructions=${tomlString(prompt)}`, session.cliSessionId, "-"]
            : ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ignore-user-config", "-C", cwd, "-m", agent.backend.model,
              "-c", `developer_instructions=${tomlString(prompt)}`, "-"];
        process = { child: start(resolved.command, args, { cwd, env, shell: false, stdio: ["pipe", "pipe", "ignore"] }),
          sessionId: session.id, backend: agent.backend.id, turn };
        children.add(process);
        if (claude) claudeChildren.set(session.id, process);
        const running = process;
        readLines(running.child, (raw) => line(running, raw));
        const exited = () => { drop(running); if (running.turn) void finish(running.turn, "failed"); };
        running.child.on("error", exited);
        running.child.on("exit", () => drop(running));
        running.child.on("close", exited);
        running.child.stdin?.on("error", exited);
        running.child.stdout?.on("error", exited);
      }
      if (turn.ended) return;
      process.turn = turn;
      turn.process = process;
      if (!process.child.stdin || !process.child.stdout) { await finish(turn, "failed"); return; }
      if (claude) process.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
      else process.child.stdin.end(text);
    } catch { await finish(turn, "failed"); }
  }
  return {
    async send(id: unknown, input: unknown, callback: Emit): Promise<{ sessionId: string }> {
      const request = sessionInput(input);
      const existingId = id === null ? null : sessionId(id);
      if (stopped) throw new StorageError("storage");
      if (existingId && active.has(existingId)) {
        callback({ sessionId: existingId, type: "error", code: "busy" });
        return { sessionId: existingId };
      }
      const turn: Turn = { id: existingId ?? randomUUID(), emit: callback, text: "", ended: false, idWrite: Promise.resolve() };
      active.set(turn.id, turn);
      try {
        let session: Session;
        if (existingId) {
          session = await options.sessions.get(existingId);
          if (request.agentId !== session.agentId || request.projectId !== session.projectId || session.messages.length > MAX_SESSION_MESSAGES - 2) throw new StorageError("invalid");
          if (!(await options.agents.list()).some((agent) => agent.id === session.agentId)) throw new StorageError("invalid");
          session = await options.sessions.appendMessage(existingId, { id: randomUUID(), role: "user", text: request.text, createdAt: new Date().toISOString() });
        } else {
          const agent = (await options.agents.list()).find((agent) => agent.id === request.agentId);
          if (!agent) throw new StorageError("invalid");
          if (agent.backend.id === "gpt") {
            await finish(turn, "unsupported");
            return { sessionId: turn.id };
          }
          session = await options.sessions.create({ ...request, agentName: agent.identity.name, agentBackend: agent.backend.id });
          active.delete(turn.id); turn.id = session.id; active.set(turn.id, turn);
        }
        if (stopped || turn.ended) return { sessionId: session.id };
        emit(turn, { sessionId: turn.id, type: "started" });
        turn.timer = setTimeout(() => { void finish(turn, "timeout"); }, options.timeoutMs ?? 10 * 60_000);
        void run(turn, session, request.text);
        return { sessionId: session.id };
      } catch (error) { active.delete(turn.id); throw error instanceof StorageError ? error : new StorageError("storage"); }
    },
    stopAll() {
      stopped = true;
      for (const turn of active.values()) void finish(turn, "failed");
      for (const process of children) kill(process);
    },
  };
}
