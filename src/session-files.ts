import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { cliSessionId, MAX_SESSION_MESSAGES, normalizeMessage, normalizeSession, sessionId, sessionSummary, sessionText,
  type Session, type SessionMessage, type SessionSummary } from "./sessions/session.js";

export class SessionFileStore extends SafeDirectory {
  private readonly directory: string;
  constructor(root: string) { super(root); this.directory = join(this.root, "sessions"); }
  async initialize(): Promise<void> { await this.initializeDirectory(this.directory); }
  list(): Promise<SessionSummary[]> {
    return this.queued(async () => (await this.listJsonFolders(this.directory, "session.json", normalizeSession))
      .map(sessionSummary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)));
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
  create(input: Pick<Session, "agentId" | "agentName" | "agentBackend" | "projectId"> & { text: string }): Promise<Session> {
    const now = new Date().toISOString();
    const id = randomUUID();
    const text = sessionText(input.text);
    const session = normalizeSession({ ...input, id, title: text.trim().slice(0, 60), createdAt: now, updatedAt: now,
      messages: [{ id: randomUUID(), role: "user", text, createdAt: now }] });
    return this.queued(async () => {
      await this.createUniqueFolder(this.directory, id, { "session.json": json(session) });
      return session;
    });
  }
  appendMessage(id: unknown, input: SessionMessage): Promise<Session> {
    const safeId = sessionId(id);
    const message = normalizeMessage(input);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (saved.messages.length >= MAX_SESSION_MESSAGES || saved.messages.some((item) => item.id === message.id)) throw new StorageError("invalid");
      const session = { ...saved, updatedAt: new Date().toISOString(), messages: [...saved.messages, message] };
      await this.write(session);
      return session;
    });
  }
  setCliSessionId(id: unknown, value: unknown): Promise<void> {
    const safeId = sessionId(id);
    const cliId = cliSessionId(value);
    return this.queued(async () => { await this.write({ ...await this.read(safeId), cliSessionId: cliId }); });
  }
  private async write(session: Session): Promise<void> {
    await this.replaceFiles(this.directory, join(this.directory, session.id), { "session.json": json(session) });
  }
}
