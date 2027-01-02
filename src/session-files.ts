import fs from "node:fs/promises";
import { normalizeTrace, type SessionTrace } from "./sessions/session-trace.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { missing, SafeDirectory } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { decodeImages } from "./session-image-files.js";
import {
  attachmentFile,
  detectImageType,
  IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  type SessionImageInput,
} from "./sessions/session-images.js";
import {
  foldSessionSearchText,
  matchSessionSearch,
  SESSION_SEARCH_LIMIT,
  sessionSearchDocument,
  sessionSearchQuery,
  type SessionSearchDocument,
  type SessionSearchResponse,
} from "./sessions/session-search.js";
import { addUsage, normalizeUsage, type SessionUsage } from "./sessions/session-usage.js";
import { normalizeSessionTags } from "./sessions/session-tags.js";
import {
  cacheSessionSummary,
  cliSessionId,
  MAX_KNOWLEDGE_KEYS,
  MAX_SESSION_MESSAGES,
  normalizeMessage,
  normalizeSession,
  readSessionSummary,
  sessionAtLimit,
  sessionId,
  sessionText,
  type CachedSessionSummary,
  type Session,
  type SessionMessage,
  type SessionSummary,
} from "./sessions/session.js";

export const SESSION_SEARCH_CACHE_CHARACTERS = 32 * 1024 * 1024;
type CachedSearchSession = Omit<SessionSearchDocument, "texts"> & {
  texts?: SessionSearchDocument["texts"];
  characters: number;
  cacheTexts: boolean;
};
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
  constructor(
    root: string,
    private readonly searchCacheCharacters = SESSION_SEARCH_CACHE_CHARACTERS,
    private readonly yieldSearch = () => new Promise<void>((resolve) => setImmediate(resolve)),
  ) {
    super(root);
    this.directory = join(this.root, "sessions");
  }
  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }
  async ensureWorkspace(): Promise<string> {
    const workspace = join(this.root, "session-workspace");
    await this.ensureDirectory(workspace);
    return workspace;
  }
  list(): Promise<SessionSummary[]> {
    return this.queued(async () => {
      this.summaries ??= new Map(
        (await this.listJsonFolders(this.directory, "session.json", normalizeSession))
          .filter((session) => !session.hidden)
          .map((session) => [session.id, cacheSessionSummary(session)]),
      );
      const now = Date.now();
      return [...this.summaries.values()]
        .map((cached) => readSessionSummary(cached, now))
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
      const yieldIfNeeded = async () => {
        if (performance.now() - lastYield >= 8) {
          await this.yieldSearch();
          lastYield = performance.now();
        }
      };
      if (!this.searchCache) {
        const sessions = await this.listJsonFolders(
          this.directory,
          "session.json",
          normalizeSession,
        );
        this.summaries ??= new Map(
          sessions
            .filter((session) => !session.hidden)
            .map((session) => [session.id, cacheSessionSummary(session)]),
        );
        const cache = new Map<string, CachedSearchSession>();
        for (const session of sessions) {
          if (session.hidden) continue;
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
            const session = await this.readJson(
              join(this.directory, cached.id, "session.json"),
              normalizeSession,
            );
            texts = sessionSearchDocument(session).texts;
            if (cached.cacheTexts && searchTextCharacters(texts) <= cached.characters)
              cached.texts = texts;
          } catch {
            continue;
          }
        }
        if (cancelled()) return empty();
        const result = matchSessionSearch({ ...cached, texts }, phrase);
        if (result) results.push(result);
        if (results.length > SESSION_SEARCH_LIMIT)
          return { results: results.slice(0, SESSION_SEARCH_LIMIT), more: true };
      }
      return cancelled() ? empty() : { results, more: false };
    });
  }
  private balanceSearchCache(): void {
    if (!this.searchCache) return;
    let remaining = this.searchCacheCharacters;
    const entries = [...this.searchCache.values()].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    );
    for (const entry of entries) {
      entry.cacheTexts = entry.characters <= remaining;
      if (entry.cacheTexts) remaining -= entry.characters;
      else delete entry.texts;
    }
    this.searchCache = new Map(entries.map((entry) => [entry.id, entry]));
  }
  private updateSearchCache(session: Session): void {
    if (!this.searchCache || session.hidden) return;
    this.searchCache.set(session.id, cacheSearchSession(session));
    this.balanceSearchCache();
  }
  clear(): Promise<void> {
    return this.queued(async () => {
      try {
        await this.remove(join(this.root, "gemini-home", ".gemini", "tmp"));
        if (!(await this.stat(this.directory))) return;
        const entries = await fs.readdir(this.directory, { withFileTypes: true });
        const removals = await Promise.allSettled(
          entries.map((entry) => {
            const path = join(this.directory, entry.name);
            if (entry.isSymbolicLink()) return fs.unlink(path);
            return entry.isDirectory() ? this.remove(path) : undefined;
          }),
        );
        if (removals.some((result) => result.status === "rejected"))
          throw new StorageError("storage");
      } catch {
        throw new StorageError("storage");
      } finally {
        this.summaries = undefined;
        this.searchCache = undefined;
      }
    });
  }
  get(id: unknown): Promise<Session> {
    const safeId = sessionId(id);
    return this.queued(() => this.read(safeId));
  }
  deleteHidden(id: unknown): Promise<void> {
    const safeId = sessionId(id);
    return this.queued(async () => {
      const session = await this.read(safeId);
      if (!session.hidden) throw new StorageError("invalid");
      const sessions = await this.listJsonFolders(this.directory, "session.json", normalizeSession);
      const pending = [safeId];
      const removed = new Set<string>();
      while (pending.length) {
        const parent = pending.pop()!;
        if (removed.has(parent)) continue;
        removed.add(parent);
        pending.push(
          ...sessions.filter((child) => child.parentSessionId === parent).map((child) => child.id),
        );
      }
      for (const childId of removed) {
        await this.removeFolder(this.directory, childId);
        this.summaries?.delete(childId);
        this.searchCache?.delete(childId);
      }
    });
  }
  private async read(id: string): Promise<Session> {
    const saved = await this.readJson(join(this.directory, id, "session.json"), normalizeSession);
    if (saved.id !== id) throw new StorageError("invalid");
    return saved;
  }
  async trace(id: unknown): Promise<SessionTrace | null> {
    return (await this.traceForRecording(id)) ?? null;
  }
  traceForRecording(id: unknown): Promise<SessionTrace | null | undefined> {
    const safeId = sessionId(id);
    return this.queued(async () => {
      try {
        const path = join(this.directory, safeId, "trace.json");
        const info = await this.stat(path);
        if (!info) return null;
        if (!info.isFile() || info.size > 20 * 1024 * 1024) return undefined;
        const trace = await this.readJson(path, normalizeTrace);
        return trace.sessionId === safeId ? trace : undefined;
      } catch {
        return undefined;
      }
    });
  }
  writeTrace(id: unknown, trace: SessionTrace, protectedSteps = 0): Promise<void> {
    const safeId = sessionId(id);
    normalizeTrace(trace);
    if (trace.sessionId !== safeId) throw new StorageError("invalid");
    let data = JSON.stringify(trace);
    if (Buffer.byteLength(data) > 20 * 1024 * 1024) {
      let excess = Buffer.byteLength(data) - 20 * 1024 * 1024 + 32;
      while (excess > 0 && trace.steps.length > protectedSteps) {
        excess -= Buffer.byteLength(JSON.stringify(trace.steps.pop())) + 1;
        trace.truncated = true;
      }
      data = JSON.stringify(trace);
      if (Buffer.byteLength(data) > 20 * 1024 * 1024) throw new StorageError("storage");
    }
    return this.queued(async () => {
      const folder = join(this.directory, safeId);
      if (!(await this.stat(folder))?.isDirectory()) throw new StorageError("storage");
      const existing = await this.stat(join(folder, "trace.json"));
      if (existing && !existing.isFile()) throw new StorageError("storage");
      await this.replaceFiles(
        this.directory,
        folder,
        { "trace.json": data },
        { "trace.json": undefined },
      );
    });
  }
  create(
    input: Pick<
      Session,
      | "agentId"
      | "agentName"
      | "agentBackend"
      | "projectId"
      | "continuedFrom"
      | "knowledgeKeys"
      | "hidden"
      | "parentSessionId"
    > & { text: string; title?: string; images?: SessionImageInput[] },
    notices: string[] = [],
  ): Promise<Session> {
    const now = new Date().toISOString();
    const id = randomUUID();
    const text = sessionText(input.text);
    const images = decodeImages(input.images ?? []);
    const session = normalizeSession({
      ...input,
      id,
      title: (input.title ?? text)
        .trim()
        .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
        .slice(0, 60),
      createdAt: now,
      updatedAt: now,
      messages: [
        ...this.notices(notices, now),
        { id: randomUUID(), role: "user", text, createdAt: now },
      ],
    });
    return this.queued(async () => {
      const parent = session.parentSessionId ? await this.read(session.parentSessionId) : undefined;
      if (images.length) {
        await this.createUniqueFolder(this.directory, id, {});
        try {
          await this.writeImages(session, session.messages.at(-1)!, images);
        } catch (error) {
          await this.remove(join(this.directory, id));
          throw error;
        }
      } else
        await this.createUniqueFolder(this.directory, id, {
          "session.json": JSON.stringify(session),
        });
      if (parent) {
        try {
          await this.write({ ...parent, childSessionIds: [...(parent.childSessionIds ?? []), id] });
        } catch (error) {
          await this.remove(join(this.directory, id));
          throw error;
        }
      }
      if (!session.hidden) this.summaries?.set(id, cacheSessionSummary(session));
      this.updateSearchCache(session);
      return session;
    });
  }
  recordKnowledge(id: string, keys: string[]): Promise<Session> {
    return this.queued(async () => {
      const saved = await this.read(sessionId(id));
      const knowledgeKeys = [...new Set([...(saved.knowledgeKeys ?? []), ...keys])].slice(
        -MAX_KNOWLEDGE_KEYS,
      );
      const next = { ...saved, knowledgeKeys };
      await this.write(next);
      return next;
    });
  }
  reserveHelperCall(id: string, cap: number): Promise<boolean> {
    return this.queued(async () => {
      const session = await this.read(sessionId(id));
      const count = session.helperCallCount ?? 0;
      if (count >= cap) return false;
      await this.write({ ...session, helperCallCount: count + 1 });
      return true;
    });
  }
  private notices(texts: string[], createdAt: string): SessionMessage[] {
    return texts.map((text) =>
      normalizeMessage({ id: randomUUID(), role: "notice", text, createdAt }),
    );
  }
  appendUserMessage(
    id: unknown,
    text: string,
    notices: string[] = [],
    inputImages?: SessionImageInput[],
  ): Promise<Session> {
    const safeId = sessionId(id);
    const now = new Date().toISOString();
    const message: SessionMessage = {
      id: randomUUID(),
      role: "user",
      text: sessionText(text),
      createdAt: now,
    };
    const images = decodeImages(inputImages ?? []);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (sessionAtLimit(saved, 1)) throw new StorageError("invalid");
      const existing = new Set(saved.messages.map((message) => message.text));
      const fresh = [...new Set(notices)].filter((text) => !existing.has(text));
      const added = sessionAtLimit(saved, fresh.length + 1) ? [] : this.notices(fresh, now);
      const session = {
        ...saved,
        updatedAt: now,
        messages: [...saved.messages, ...added, message],
      };
      if (images.length) await this.writeImages(session, message, images);
      else await this.write(session);
      return session;
    });
  }
  appendMessage(
    id: unknown,
    input: SessionMessage,
    value?: string,
    turnUsage?: SessionUsage,
  ): Promise<Session> {
    const safeId = sessionId(id);
    const message = normalizeMessage(input);
    const cliId = value === undefined ? undefined : cliSessionId(value);
    const turn = normalizeUsage(turnUsage);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      if (
        saved.messages.length >= MAX_SESSION_MESSAGES ||
        saved.messages.some((item) => item.id === message.id)
      )
        throw new StorageError("invalid");
      const usage = turn ? addUsage(saved.usage, turn) : undefined;
      const session = {
        ...saved,
        updatedAt: new Date().toISOString(),
        messages: [...saved.messages, message],
        ...(cliId === undefined || cliId === saved.cliSessionId ? {} : { cliSessionId: cliId }),
        ...(usage ? { usage } : {}),
      };
      if (cliId !== undefined) delete session.restartAfterStop;
      await this.write(session);
      if (turn) await this.propagateUsage(session, turn);
      return session;
    });
  }
  resetAfterStop(id: unknown): Promise<void> {
    const safeId = sessionId(id);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      delete saved.cliSessionId;
      saved.restartAfterStop = true;
      await this.write(saved);
    });
  }
  setCliSessionId(id: unknown, value: unknown, turnUsage?: SessionUsage): Promise<void> {
    const safeId = sessionId(id);
    const cliId = cliSessionId(value);
    const turn = normalizeUsage(turnUsage);
    return this.queued(async () => {
      const saved = await this.read(safeId);
      const usage = turn ? addUsage(saved.usage, turn) : undefined;
      if (saved.cliSessionId !== cliId || usage || saved.restartAfterStop) {
        delete saved.restartAfterStop;
        await this.write({ ...saved, cliSessionId: cliId, ...(usage ? { usage } : {}) });
      }
      if (turn) await this.propagateUsage(saved, turn);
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
      await this.propagateUsage(saved, turn);
    });
  }
  private async propagateUsage(session: Session, turn: SessionUsage): Promise<void> {
    const seen = new Set([session.id]);
    let parentId = session.parentSessionId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = await this.read(parentId);
      const usage = addUsage(parent.usage, turn);
      if (usage) await this.write({ ...parent, usage });
      parentId = parent.parentSessionId;
    }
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
  async attachment(id: unknown, file: unknown): Promise<string> {
    const safeId = sessionId(id);
    const safeFile = attachmentFile(file);
    return this.queued(async () => {
      try {
        const session = await this.read(safeId);
        if (
          !session.messages.some(
            (message) =>
              message.role === "user" &&
              message.attachments?.some((attachment) => attachment.file === safeFile),
          )
        )
          throw new StorageError("invalid");
        const path = join(this.directory, safeId, "attachments", safeFile);
        const info = await this.stat(path);
        if (!info?.isFile() || info.size > MAX_IMAGE_BYTES) throw new StorageError("invalid");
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
          const type = detectImageType(data);
          if (length !== info.size || !type) throw new StorageError("invalid");
          return `data:${type};base64,${data.toString("base64")}`;
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (error instanceof StorageError) throw error;
        throw new StorageError(missing(error) ? "invalid" : "storage");
      }
    });
  }
  private async writeImages(
    session: Session,
    message: SessionMessage,
    images: ReturnType<typeof decodeImages>,
  ): Promise<void> {
    if (message.role !== "user") throw new StorageError("invalid");
    const folder = join(this.directory, session.id, "attachments");
    await this.ensureDirectory(folder);
    const pending = new Map<string, string>();
    const written: string[] = [];
    message.attachments = images.map((image, index) => ({
      file: `${message.id}-${index + 1}.${IMAGE_EXTENSIONS[image.type]}`,
      name: image.name,
      type: image.type,
      bytes: image.bytes.length,
    }));
    try {
      for (const [index, image] of images.entries()) {
        const temporary = join(this.directory, `.tmp-${randomUUID()}`);
        pending.set(temporary, join(folder, message.attachments[index].file));
        await fs.writeFile(temporary, image.bytes, { flag: "wx", mode: 0o600 });
      }
      for (const [temporary, destination] of pending) {
        await fs.rename(temporary, destination);
        pending.delete(temporary);
        written.push(destination);
      }
      await this.write(session);
    } catch (error) {
      await Promise.all(written.map((path) => fs.rm(path, { force: true })));
      throw error;
    } finally {
      await Promise.all([...pending.keys()].map((path) => fs.rm(path, { force: true })));
    }
  }
  private async write(session: Session): Promise<void> {
    await this.replaceFiles(
      this.directory,
      join(this.directory, session.id),
      { "session.json": JSON.stringify(session) },
      { "session.json": undefined },
    );
    if (!session.hidden) this.summaries?.set(session.id, cacheSessionSummary(session));
    this.updateSearchCache(session);
  }
}
