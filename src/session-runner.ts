import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentFileStore } from "./agent-files.js";
import type { SavedAgent } from "./agents/agent.js";
import type { SavedProject } from "./projects/project.js";
import { readContextFiles } from "./context-file-reader.js";
import type { ProjectFileStore } from "./project-files.js";
import type { SessionFileStore } from "./session-files.js";
import type { ClaudeCli } from "./claude-cli.js";
import type { CodexCli } from "./codex-cli.js";
import type { GeminiCli } from "./gemini-cli.js";
import { harnessToConfig } from "./agents/harness-config.js";
import { fitMemoryPrompt, memoryEntry, memoryRequest, nothingNew, type MemoryUpdateResult } from "./agents/agent-memory.js";
import { S } from "./strings.js";
import { projectContext } from "./projects/context.js";
import { StorageError } from "./storage-result.js";
import { fieldText } from "./text-validation.js";
import { claudeSession } from "./sessions/claude-session.js";
import { codexSession, tomlString } from "./sessions/codex-session.js";
import { geminiSession } from "./sessions/gemini-session.js";
import type { SessionAdapter } from "./sessions/session-adapter.js";
import { priceUsage, type SessionUsage } from "./sessions/session-usage.js";
import { cliSessionId, isSessionBackend, MAX_REPLY_TEXT, sessionAtLimit, sessionId, sessionInput,
  type Session, type SessionEvent, type SessionErrorCode, type SessionMessage, type SessionSendResult } from "./sessions/session.js";

export type SessionChild = Pick<ChildProcess, "pid" | "on" | "kill" | "stdin" | "stdout">;
export type SessionSpawn = (command: string, args: string[], options: SpawnOptions) => SessionChild;
type Emit = (event: SessionEvent) => void;
type HiddenResult = { text: string } | { code: SessionErrorCode };
interface Turn {
  id: string; emit: Emit; text: string; ended: boolean;
  timer?: ReturnType<typeof setTimeout>; child?: SessionChild; adapter?: SessionAdapter;
  cliId?: string; savedCliId?: string;
  model?: string; usage?: SessionUsage;
  deltaTimer?: ReturnType<typeof setTimeout>; pending?: { text: string; replace?: true };
  hidden?: (result: HiddenResult) => void;
}

/** Frame bytes before decoding so both the buffer and each JSON line are bounded. */
function readLines(child: SessionChild, consume: (line: string) => void) {
  let decoder = new StringDecoder("utf8");
  let pending = "";
  let bytes = 0;
  let skipping = false;
  const flush = () => {
    if (!skipping && bytes) consume(pending + decoder.end());
    pending = ""; bytes = 0; skipping = false; decoder = new StringDecoder("utf8");
  };
  child.stdout?.on("data", (data: Buffer | string) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      bytes += part.length;
      if (bytes > 4 * 1024 * 1024) { skipping = true; pending = ""; }
      if (!skipping) pending += decoder.write(part);
      if (newline < 0) break;
      flush();
      start = newline + 1;
    }
  });
  child.stdout?.on("end", flush);
  return flush;
}

export function createSessionRunner(options: {
  claudeCli: Pick<ClaudeCli, "status" | "resolve">;
  codexCli: Pick<CodexCli, "status" | "resolve">;
  geminiCli: Pick<GeminiCli, "status" | "resolve">;
  agents: Pick<AgentFileStore, "list" | "readMemory" | "appendMemory">; projects: Pick<ProjectFileStore, "list">;
  sessions: SessionFileStore; workspace: string; spawn?: SessionSpawn; timeoutMs?: number;
  platform?: NodeJS.Platform; kill?: typeof process.kill;
}) {
  const start = options.spawn ?? spawn;
  const detached = (options.platform ?? process.platform) !== "win32";
  const killGroup = options.kill ?? process.kill;
  const adapters = { claude: claudeSession(options.claudeCli), codex: codexSession(options.codexCli), gemini: geminiSession(options.geminiCli) };
  const active = new Map<string, Turn>();
  const children = new Set<SessionChild>();
  let stopped = false;
  const emit = (turn: Turn, event: SessionEvent) => {
    try { turn.emit(event); } catch { /* The window may have closed. */ }
  };
  function kill(child: SessionChild) {
    children.delete(child);
    if (detached && child.pid) {
      try { killGroup(-child.pid, "SIGKILL"); return; } catch { /* Fall back if the process group is already gone. */ }
    }
    try { child.kill("SIGKILL"); } catch { /* No process details leave the runner. */ }
  }
  function flushDelta(turn: Turn) {
    clearTimeout(turn.deltaTimer);
    turn.deltaTimer = undefined;
    if (turn.pending) emit(turn, { sessionId: turn.id, type: "delta", ...turn.pending });
    turn.pending = undefined;
  }
  async function finish(turn: Turn, code?: SessionErrorCode, finalText?: string) {
    if (turn.ended) return;
    turn.ended = true;
    clearTimeout(turn.timer);
    flushDelta(turn);
    if (code && turn.child) kill(turn.child);
    let message: SessionMessage | undefined;
    let usage: SessionUsage | undefined;
    try { usage = turn.usage ? priceUsage(turn.usage) : undefined; } catch { /* Usage must not change the turn outcome. */ }
    if (turn.hidden) {
      try {
        const newId = turn.cliId !== turn.savedCliId ? turn.cliId : undefined;
        if (newId) await options.sessions.setCliSessionId(turn.id, newId, usage);
        else if (usage) {
          try { await options.sessions.recordUsage(turn.id, usage); } catch { /* Usage must not change the turn outcome. */ }
        }
      } catch { code = "failed"; if (turn.child) kill(turn.child); }
      // The caller owns the active slot until memory and its notice are saved.
      // Hidden turns never persist the request/reply or publish renderer events.
      turn.hidden(code ? { code } : { text: (finalText || turn.text).slice(0, MAX_REPLY_TEXT) });
      return;
    }
    try {
      const text = (code ? turn.text : finalText || turn.text).slice(0, MAX_REPLY_TEXT);
      const newId = turn.cliId !== turn.savedCliId ? turn.cliId : undefined;
      if (text.trim()) {
        message = { id: randomUUID(), role: "agent", text, createdAt: new Date().toISOString(), ...(code ? { failed: true as const } : {}) };
        await options.sessions.appendMessage(turn.id, message, newId, usage);
      } else {
        if (newId) await options.sessions.setCliSessionId(turn.id, newId, usage);
        else if (usage) {
          try { await options.sessions.recordUsage(turn.id, usage); } catch { /* Usage must not change the turn outcome. */ }
        }
        if (!code) { code = "failed"; if (turn.child) kill(turn.child); }
      }
    } catch { code = "failed"; if (turn.child) kill(turn.child); }
    active.delete(turn.id);
    if (code) emit(turn, { sessionId: turn.id, type: "error", code });
    else if (message) emit(turn, { sessionId: turn.id, type: "done", message });
  }
  function delta(turn: Turn, text: string, replace?: true) {
    const next = text.slice(0, replace ? MAX_REPLY_TEXT : MAX_REPLY_TEXT - turn.text.length);
    turn.text = replace ? next : turn.text + next;
    if (turn.hidden) return;
    if (!next && !replace) return;
    turn.pending = replace ? { text: next, replace } : { ...turn.pending, text: (turn.pending?.text ?? "") + next };
    turn.deltaTimer ??= setTimeout(() => flushDelta(turn), 50);
  }
  function line(turn: Turn, raw: string) {
    if (turn.ended) return;
    try {
      for (const event of turn.adapter!.parse(raw)) {
        if (turn.ended) break;
        if (event.type === "cliId") {
          try { turn.cliId = cliSessionId(event.id); } catch { /* Ignore invalid CLI IDs. */ }
        } else if (event.type === "delta") delta(turn, event.text, event.replace);
        else if (event.type === "usage") {
          let model = turn.model!;
          try { model = fieldText(event.model, { kind: "text", maxLength: 200, required: true }); } catch { /* Use the configured model. */ }
          turn.usage = { tokensIn: event.tokensIn, tokensOut: event.tokensOut, model };
        }
        else void finish(turn, event.type === "failed" ? "failed" : undefined, event.type === "done" ? event.text : undefined);
      }
    } catch { /* Ignore malformed lines. */ }
  }
  function attach(turn: Turn, child: SessionChild) {
    const flush = readLines(child, (raw) => line(turn, raw));
    const failed = () => { void finish(turn, "failed"); };
    child.on("error", failed);
    child.on("close", () => { flush(); children.delete(child); failed(); });
    child.stdin?.on("error", failed);
    child.stdout?.on("error", failed);
  }
  async function context(session: Session, agent: SavedAgent, project?: SavedProject) {
    let memory = "";
    if (agent.memory.enabled) {
      try { memory = (await options.agents.readMemory(agent.id)).text; }
      catch { /* Unreadable memory must not prevent a turn. */ }
    }
    const base = harnessToConfig(agent.harness) + (project ? "\n\n" + projectContext(project) : "");
    const { prompt } = fitMemoryPrompt(memory, base, options.platform ?? process.platform,
      agent.backend.id === "codex" ? (value) => `developer_instructions=${tomlString(value)}` : undefined);
    const cwd = project?.localPath && isAbsolute(project.localPath) && (await fs.stat(project.localPath).catch(() => undefined))?.isDirectory()
      ? project.localPath : options.workspace;
    return { prompt, cwd, model: agent.backend.model, cliSessionId: session.cliSessionId };
  }
  async function run(turn: Turn, session: Session, agent: SavedAgent, text: string, project?: SavedProject) {
    try {
      if (!isSessionBackend(agent.backend.id) || agent.backend.id !== session.agentBackend) { await finish(turn, "unsupported"); return; }
      const adapter = adapters[agent.backend.id];
      turn.adapter = adapter;
      turn.cliId = turn.savedCliId = session.cliSessionId;
      const [status, config] = await Promise.all([adapter.status(), context(session, agent, project)]);
      turn.model = config.model;
      if (turn.ended) return;
      if (!status.installed) { await finish(turn, "notInstalled"); return; }
      if (!status.ready) { await finish(turn, "notConnected"); return; }
      const resolved = await adapter.resolve();
      if (turn.ended || stopped) return;
      if (!resolved) { await finish(turn, "notInstalled"); return; }
      if ("error" in resolved) { await finish(turn, resolved.error); return; }
      const child = start(resolved.command, adapter.args(config), { cwd: config.cwd, env: resolved.env, detached, shell: false, stdio: ["pipe", "pipe", "ignore"] });
      turn.child = child;
      children.add(child);
      attach(turn, child);
      if (!child.stdin || !child.stdout) { await finish(turn, "failed"); return; }
      child.stdin.end(adapter.input(text, config));
    } catch { await finish(turn, "failed"); }
  }
  return {
    busy: () => active.size > 0,
    async updateMemory(id: unknown): Promise<MemoryUpdateResult> {
      const safeId = sessionId(id);
      if (stopped) throw new StorageError("storage");
      if (active.has(safeId)) throw new StorageError("busy");
      let complete!: (result: HiddenResult) => void;
      const completed = new Promise<HiddenResult>((resolve) => { complete = resolve; });
      const turn: Turn = { id: safeId, emit: () => {}, hidden: complete, text: "", ended: false };
      active.set(safeId, turn);
      try {
        const session = await options.sessions.get(safeId);
        if (!session.cliSessionId || sessionAtLimit(session, 1)) throw new StorageError("invalid");
        const agent = (await options.agents.list()).find((item) => item.id === session.agentId);
        if (!agent?.memory.enabled) throw new StorageError("invalid");
        const project = session.projectId ? (await options.projects.list()).find((item) => item.id === session.projectId) : undefined;
        if (!turn.ended && !stopped) {
          turn.timer = setTimeout(() => { void finish(turn, "timeout"); }, options.timeoutMs ?? 10 * 60_000);
          void run(turn, session, agent, memoryRequest(agent.memory.categories), project);
        }
        const result = await completed;
        if ("code" in result) throw new StorageError(result.code);
        if (stopped) throw new StorageError("failed");
        let outcome: MemoryUpdateResult["outcome"] = "nothing";
        if (!nothingNew(result.text)) {
          const appended = await options.agents.appendMemory(agent.id, memoryEntry(result.text, new Date()));
          outcome = appended === "added" ? "updated" : "full";
        }
        try {
          await options.sessions.appendMessage(safeId, {
            id: randomUUID(), role: "notice", text: S.memory.outcomes[outcome], createdAt: new Date().toISOString(),
          });
        } catch { /* The outcome is already decided. Retrying could duplicate saved memory. */ }
        return { outcome };
      } catch (error) { throw error instanceof StorageError ? error : new StorageError("storage"); }
      finally { active.delete(safeId); }
    },
    async send(id: unknown, input: unknown, callback: Emit, call: { timeoutMs?: number; title?: string } = {}): Promise<SessionSendResult> {
      const request = sessionInput(input);
      const existingId = id === null ? null : sessionId(id);
      if (stopped) throw new StorageError("storage");
      if (existingId && active.has(existingId)) {
        callback({ sessionId: existingId, type: "error", code: "busy" });
        return { sessionId: existingId };
      }
      const turn: Turn = { id: existingId ?? randomUUID(), emit: callback, text: "", ended: false };
      active.set(turn.id, turn);
      try {
        let session: Session | undefined;
        if (existingId) {
          session = await options.sessions.get(existingId);
          if (request.agentId !== session.agentId || request.projectId !== session.projectId || sessionAtLimit(session)) throw new StorageError("invalid");
        }
        const agent = (await options.agents.list()).find((item) => item.id === request.agentId);
        if (!agent) throw new StorageError("invalid");
        const backend = session?.agentBackend ?? agent.backend.id;
        if (!isSessionBackend(backend)) { active.delete(turn.id); return { error: "unsupported" }; }
        const project = request.projectId ? (await options.projects.list()).find((item) => item.id === request.projectId) : undefined;
        const contextFiles = session?.cliSessionId ? { prefix: "", notices: [] }
          : await readContextFiles([...(project?.contextFiles ?? []), ...agent.contextFiles]);
        if (session) {
          session = await options.sessions.appendUserMessage(session.id, request.text, contextFiles.notices);
        } else {
          session = await options.sessions.create({ ...request, title: call.title, agentName: agent.identity.name, agentBackend: backend }, contextFiles.notices);
          active.delete(turn.id); turn.id = session.id; active.set(turn.id, turn);
        }
        if (stopped || turn.ended) { active.delete(turn.id); return { sessionId: session.id }; }
        emit(turn, { sessionId: turn.id, type: "started" });
        turn.timer = setTimeout(() => { void finish(turn, "timeout"); }, call.timeoutMs ?? options.timeoutMs ?? 10 * 60_000);
        void run(turn, session, agent, contextFiles.prefix + request.text, project);
        return { sessionId: session.id };
      } catch (error) { active.delete(turn.id); throw error instanceof StorageError ? error : new StorageError("storage"); }
    },
    stopAll() {
      stopped = true;
      for (const turn of active.values()) void finish(turn, "failed");
      for (const child of children) kill(child);
    },
  };
}
