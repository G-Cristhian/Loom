import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { addUsage, normalizeUsage, type SessionUsage } from "./sessions/session-usage.js";
import { cacheSessionSummary, cliSessionId, MAX_SESSION_MESSAGES, normalizeMessage, normalizeSession, readSessionSummary, sessionAtLimit, sessionId, sessionText,
  type CachedSessionSummary, type Session, type SessionMessage, type SessionSummary } from "./sessions/session.js";

export class SessionFileStore extends SafeDirectory {
  private readonly directory: string;
  private summaries?: Map<string, CachedSessionSummary>;
  constructor(root: string) { super(root); this.directory = join(this.root, "sessions"); }
  async initialize(): Promise<void> { await this.initializeDirectory(this.directory); }
  async ensureWorkspace(): Promise<string> {
    const workspace = join(this.root, "session-workspace");
    await this.ensureDirectory(workspace);
    return workspace;
  }
  list(): Promise<SessionSummary[]> {
    return this.queued(async () => {
      this.summaries ??= new Map((await this.listJsonFolders(this.directory, "session.json", normalizeSession))
        .map((session) => [session.id, cacheSessionSummary(session)]));
      const now = Date.now();
      return [...this.summaries.values()].map((cached) => readSessionSummary(cached, now))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    });
  }
  clear(): Promise<void> {
    return this.queued(async () => {
      try {
        await this.remove(join(this.root, "gemini-home", ".gemini", "tmp"));
        if (!(await this.stat(this.directory))) return;
        const entries = await fs.readdir(this.directory, { withFileTypes: true });
        const removals = await Promise.allSettled(entries.map((entry) => {
          const path = join(this.directory, entry.name);
          if (entry.isSymbolicLink()) return fs.unlink(path);
          if (entry.isDirectory()) return this.remove(path);
        }));
        if (removals.some((result) => result.status === "rejected")) throw new StorageError("storage");
      } catch { throw new StorageError("storage"); }
      finally { this.summaries = undefined; }
    });
  }
  get(id: unknown): Promise<Session> {
    const safeId = sessionId(id);
    return this.queued(() => this.read(safeId));
  }
  private async read(id: string): Promise<Session> {
    const saved = await this.readJson(join(this.directory, id, "session.json"), normalizeSession);
    if (saved.id !== id) throw new StorageError("invalid");
    return saved;
  }
  create(input: Pick<Session, "agentId" | "agentName" | "agentBackend" | "projectId"> & { text: string; title?: string }, notices: string[] = []): Promise<Session> {
    const now = new Date().toISOString();
    const id = randomUUID();
    const text = sessionText(input.text);
    const session = normalizeSession({ ...input, id, title: (input.title ?? text).trim().replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").slice(0, 60), createdAt: now, updatedAt: now,
      messages: [...this.notices(notices, now), { id: randomUUID(), role: "user", text, createdAt: now }] });
    return this.queued(async () => {
      await this.createUniqueFolder(this.directory, id, { "session.json": JSON.stringify(session) });
      this.summaries?.set(id, cacheSessionSummary(session));
      return session;
    });
  }
  private notices(texts: string[], createdAt: string): SessionMessage[] {
    return texts.map((text) => normalizeMessage({ id: randomUUID(), role: "notice", text, createdAt }));
  }
  appendUserMessage(id: unknown, text: string, notices: string[] = []): Promise<Session> {
    const safeId = sessionId(id);
    const now = new Date().toISOString();
    const message: SessionMessage = { id: randomUUID(), role: "user", text: sessionText(text), createdAt: now };
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (sessionAtLimit(saved)) throw new StorageError("invalid");
      const existing = new Set(saved.messages.map((message) => message.text));
      const fresh = [...new Set(notices)].filter((text) => !existing.has(text));
      const added = sessionAtLimit(saved, fresh.length) ? [] : this.notices(fresh, now);
      const session = { ...saved, updatedAt: now, messages: [...saved.messages, ...added, message] };
      await this.write(session);
      return session;
    });
  }
  appendMessage(id: unknown, input: SessionMessage, value?: string, turnUsage?: SessionUsage): Promise<Session> {
    const safeId = sessionId(id);
    const message = normalizeMessage(input);
    const cliId = value === undefined ? undefined : cliSessionId(value);
    const turn = normalizeUsage(turnUsage);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (saved.messages.length >= MAX_SESSION_MESSAGES || saved.messages.some((item) => item.id === message.id)) throw new StorageError("invalid");
      const usage = turn ? addUsage(saved.usage, turn) : undefined;
      const session = { ...saved, updatedAt: new Date().toISOString(), messages: [...saved.messages, message],
        ...(cliId === undefined || cliId === saved.cliSessionId ? {} : { cliSessionId: cliId }), ...(usage ? { usage } : {}) };
      await this.write(session);
      return session;
    });
  }
  setCliSessionId(id: unknown, value: unknown, turnUsage?: SessionUsage): Promise<void> {
    const safeId = sessionId(id);
    const cliId = cliSessionId(value);
    const turn = normalizeUsage(turnUsage);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      const usage = turn ? addUsage(saved.usage, turn) : undefined;
      if (saved.cliSessionId !== cliId || usage) await this.write({ ...saved, cliSessionId: cliId, ...(usage ? { usage } : {}) });
    });
  }
  recordUsage(id: unknown, input: SessionUsage): Promise<void> {
    const safeId = sessionId(id);
    const turn = normalizeUsage(input);
    if (!turn) return Promise.resolve();
    return this.queued(async () => {
      const saved = await this.read(safeId);
      const usage = addUsage(saved.usage, turn);
      if (usage) await this.write({ ...saved, usage });
    });
  }
  private async write(session: Session): Promise<void> {
    await this.replaceFiles(this.directory, join(this.directory, session.id), { "session.json": JSON.stringify(session) }, { "session.json": undefined });
    this.summaries?.set(session.id, cacheSessionSummary(session));
  }
}
