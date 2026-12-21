import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { decodeImages, detectImageType } from "./session-image-files.js";
import { attachmentFile, IMAGE_EXTENSIONS, MAX_IMAGE_BYTES, type SessionImageInput } from "./sessions/session-images.js";
import { foldSessionSearchText, matchSessionSearch, SESSION_SEARCH_LIMIT, sessionSearchDocument, sessionSearchQuery,
  type SessionSearchDocument, type SessionSearchResponse } from "./sessions/session-search.js";
import { addUsage, normalizeUsage, type SessionUsage } from "./sessions/session-usage.js";
import { normalizeSessionTags } from "./sessions/session-tags.js";
import { cacheSessionSummary, cliSessionId, MAX_SESSION_MESSAGES, normalizeMessage, normalizeSession, readSessionSummary, sessionAtLimit, sessionId, sessionText,
  type CachedSessionSummary, type Session, type SessionMessage, type SessionSummary } from "./sessions/session.js";

export const SESSION_SEARCH_CACHE_CHARACTERS = 32 * 1024 * 1024;
type CachedSearchSession = Omit<SessionSearchDocument, "texts"> & { texts?: SessionSearchDocument["texts"]; characters: number; cacheTexts: boolean };
function searchTextCharacters(texts: SessionSearchDocument["texts"]): number {
  return texts.reduce((total, text) => total + text.original.length + text.folded.length, 0);
}
function cacheSearchSession(session: Session): CachedSearchSession {
  const document = sessionSearchDocument(session);
  return { ...document, characters: searchTextCharacters(document.texts), cacheTexts: false };
}

export class SessionFileStore extends SafeDirectory {
  private readonly directory: string;
  private summaries?: Map<string, CachedSessionSummary>;
  private searchCache?: Map<string, CachedSearchSession>;
  private searchGeneration = 0;
  constructor(root: string, private readonly searchCacheCharacters = SESSION_SEARCH_CACHE_CHARACTERS,
    private readonly yieldSearch = () => new Promise<void>((resolve) => setImmediate(resolve))) {
    super(root); this.directory = join(this.root, "sessions");
  }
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
  search(query: unknown): Promise<SessionSearchResponse> {
    const phrase = foldSessionSearchText(sessionSearchQuery(query));
    const generation = ++this.searchGeneration;
    return this.queued(async () => {
      const empty = (): SessionSearchResponse => ({ results: [], more: false });
      const cancelled = () => generation !== this.searchGeneration;
      if (cancelled()) return empty();
      let lastYield = performance.now();
      // Keep the queue held across yields so writes cannot mutate the cache.
      const yieldIfNeeded = async () => {
        if (performance.now() - lastYield >= 8) {
          await this.yieldSearch();
          lastYield = performance.now();
        }
      };
      if (!this.searchCache) {
        const sessions = await this.listJsonFolders(this.directory, "session.json", normalizeSession);
        this.summaries ??= new Map(sessions.map((session) => [session.id, cacheSessionSummary(session)]));
        const cache = new Map<string, CachedSearchSession>();
        for (const session of sessions) {
          await yieldIfNeeded();
          if (cancelled()) return empty();
          cache.set(session.id, cacheSearchSession(session));
        }
        this.searchCache = cache;
        this.balanceSearchCache();
      }
      const results: SessionSearchResponse["results"] = [];
      for (const cached of this.searchCache.values()) {
        await yieldIfNeeded();
        if (cancelled()) return empty();
        let texts = cached.texts;
        if (!texts) {
          try {
            const session = await this.readJson(join(this.directory, cached.id, "session.json"), normalizeSession);
            texts = sessionSearchDocument(session).texts;
            if (cached.cacheTexts && searchTextCharacters(texts) <= cached.characters) cached.texts = texts;
          } catch { continue; }
        }
        if (cancelled()) return empty();
        const result = matchSessionSearch({ ...cached, texts }, phrase);
        if (result) results.push(result);
        if (results.length > SESSION_SEARCH_LIMIT) return { results: results.slice(0, SESSION_SEARCH_LIMIT), more: true };
      }
      return cancelled() ? empty() : { results, more: false };
    });
  }
  private balanceSearchCache(): void {
    if (!this.searchCache) return;
    let remaining = this.searchCacheCharacters;
    const entries = [...this.searchCache.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    for (const entry of entries) {
      // Reserve space even if an evicted entry only became eligible after a
      // later write. Its texts are filled on the next search that reaches it.
      entry.cacheTexts = entry.characters <= remaining;
      if (entry.cacheTexts) remaining -= entry.characters;
      else delete entry.texts;
    }
    // Map insertion order makes every search scan newest first and stop at 51.
    this.searchCache = new Map(entries.map((entry) => [entry.id, entry]));
  }
  private updateSearchCache(session: Session): void {
    if (!this.searchCache) return;
    this.searchCache.set(session.id, cacheSearchSession(session));
    this.balanceSearchCache();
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
      finally { this.summaries = undefined; this.searchCache = undefined; }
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
  create(input: Pick<Session, "agentId" | "agentName" | "agentBackend" | "projectId" | "continuedFrom"> & { text: string; title?: string; images?: SessionImageInput[] }, notices: string[] = []): Promise<Session> {
    const now = new Date().toISOString();
    const id = randomUUID();
    const text = sessionText(input.text);
    const images = decodeImages(input.images ?? []);
    const session = normalizeSession({ ...input, id, title: (input.title ?? text).trim().replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").slice(0, 60), createdAt: now, updatedAt: now,
      messages: [...this.notices(notices, now), { id: randomUUID(), role: "user", text, createdAt: now }] });
    return this.queued(async () => {
      if (images.length) {
        await this.createUniqueFolder(this.directory, id, {});
        try { await this.writeImages(session, session.messages.at(-1)!, images); }
        catch (error) { await this.remove(join(this.directory, id)); throw error; }
      } else await this.createUniqueFolder(this.directory, id, { "session.json": JSON.stringify(session) });
      this.summaries?.set(id, cacheSessionSummary(session));
      this.updateSearchCache(session);
      return session;
    });
  }
  private notices(texts: string[], createdAt: string): SessionMessage[] {
    return texts.map((text) => normalizeMessage({ id: randomUUID(), role: "notice", text, createdAt }));
  }
  appendUserMessage(id: unknown, text: string, notices: string[] = [], inputImages?: SessionImageInput[]): Promise<Session> {
    const safeId = sessionId(id);
    const now = new Date().toISOString();
    const message: SessionMessage = { id: randomUUID(), role: "user", text: sessionText(text), createdAt: now };
    const images = decodeImages(inputImages ?? []);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (sessionAtLimit(saved)) throw new StorageError("invalid");
      const existing = new Set(saved.messages.map((message) => message.text));
      const fresh = [...new Set(notices)].filter((text) => !existing.has(text));
      const added = sessionAtLimit(saved, fresh.length) ? [] : this.notices(fresh, now);
      const session = { ...saved, updatedAt: now, messages: [...saved.messages, ...added, message] };
      if (images.length) await this.writeImages(session, message, images);
      else await this.write(session);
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
  setTags(id: unknown, input: unknown): Promise<Session> {
    const safeId = sessionId(id);
    const tags = normalizeSessionTags(input);
    return this.queued(async () => {
      const session = await this.read(safeId);
      if (tags.length) session.tags = tags;
      else delete session.tags;
      await this.write(session);
      return session;
    });
  }
  attachment(id: unknown, file: unknown): Promise<string> {
    const safeId = sessionId(id);
    const safeFile = attachmentFile(file);
    return this.queued(async () => {
      const session = await this.read(safeId);
      const attachment = session.messages.flatMap((message) => message.role === "user" ? message.attachments ?? [] : [])
        .find((item) => item.file === safeFile);
      if (!attachment) throw new StorageError("invalid");
      const path = join(this.directory, safeId, "attachments", safeFile);
      const info = await this.stat(path);
      if (!info?.isFile() || info.size > MAX_IMAGE_BYTES || info.size !== attachment.bytes) throw new StorageError("invalid");
      // Bound the read too, including when a file grows after stat.
      const handle = await fs.open(path, "r");
      try {
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
          const read = await handle.read(bytes, length, bytes.length - length, null);
          if (!read.bytesRead) break;
          length += read.bytesRead;
        }
        const data = bytes.subarray(0, length);
        if (length !== attachment.bytes || detectImageType(data) !== attachment.type) throw new StorageError("invalid");
        return `data:${attachment.type};base64,${data.toString("base64")}`;
      } finally { await handle.close(); }
    });
  }
  /** Hold the store queue while staging images, then publish the message last. */
  private async writeImages(session: Session, message: SessionMessage, images: ReturnType<typeof decodeImages>): Promise<void> {
    if (message.role !== "user") throw new StorageError("invalid");
    const folder = join(this.directory, session.id, "attachments");
    await this.ensureDirectory(folder);
    const pending = new Map<string, string>();
    const written: string[] = [];
    message.attachments = images.map((image, index) => ({ file: `${message.id}-${index + 1}.${IMAGE_EXTENSIONS[image.type]}`,
      name: image.name, type: image.type, bytes: image.bytes.length }));
    try {
      for (const [index, image] of images.entries()) {
        const temporary = join(this.directory, `.tmp-${randomUUID()}`);
        pending.set(temporary, join(folder, message.attachments[index].file));
        await fs.writeFile(temporary, image.bytes, { flag: "wx", mode: 0o600 });
      }
      for (const [temporary, destination] of pending) {
        await fs.rename(temporary, destination);
        pending.delete(temporary); written.push(destination);
      }
      await this.write(session);
    } catch (error) {
      await Promise.all(written.map((path) => fs.rm(path, { force: true })));
      throw error;
    } finally { await Promise.all([...pending.keys()].map((path) => fs.rm(path, { force: true }))); }
  }
  // Every update reads the current session inside queued(), including runner
  // appends, CLI ID changes and usage writes. Mid-turn tag edits are preserved.
  private async write(session: Session): Promise<void> {
    await this.replaceFiles(this.directory, join(this.directory, session.id), { "session.json": JSON.stringify(session) }, { "session.json": undefined });
    this.summaries?.set(session.id, cacheSessionSummary(session));
    this.updateSearchCache(session);
  }
}
