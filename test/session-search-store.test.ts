import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore, SESSION_SEARCH_CACHE_CHARACTERS } from "../src/session-files.js";
import * as searchMatching from "../src/sessions/session-search.js";
import type { Session, SessionMessage } from "../src/sessions/session.js";

let root: string;
let store: SessionFileStore;
const input = {
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude" as const,
  title: "Conversation",
  text: "First prompt",
};
const message: SessionMessage = {
  id: "reply",
  role: "agent",
  text: "Fresh answer",
  createdAt: "2026-01-02T00:00:00.000Z",
};
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-search-"));
  store = new SessionFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function save(index: number, text = "Find this token", extra: Partial<Session> = {}) {
  const id = `saved-${String(index).padStart(3, "0")}`;
  const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  const session: Session = {
    id,
    agentId: input.agentId,
    agentName: input.agentName,
    agentBackend: input.agentBackend,
    title: input.title,
    createdAt,
    updatedAt: createdAt,
    messages: [{ id: "prompt", role: "user", text, createdAt }],
    ...extra,
  };
  const folder = join(root, "sessions", id);
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "session.json"), JSON.stringify(session));
  return session;
}
const ids = (response: Awaited<ReturnType<SessionFileStore["search"]>>) =>
  response.results.map((item) => item.id);

it("builds search lazily, shares its initial folder scan with summaries, and never writes an index", async () => {
  const saved = await store.create(input);
  const read = vi.spyOn(fs, "readFile");
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  const listing = vi.spyOn(fs, "readdir");
  expect(read).not.toHaveBeenCalled();
  expect(ids(await store.search("prompt"))).toEqual([saved.id]);
  expect(read).toHaveBeenCalledOnce();
  expect(listing).toHaveBeenCalledOnce();
  read.mockClear();
  listing.mockClear();
  const response = await store.search("prompt");
  response.results[0].title = "Changed";
  response.results[0].snippet.match = "Changed";
  expect((await store.search("prompt")).results[0]).toMatchObject({
    title: "Conversation",
    snippet: { match: "prompt" },
  });
  expect(await store.list()).toHaveLength(1);
  expect(read).not.toHaveBeenCalled();
  expect(listing).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
  expect(await fs.readdir(root)).toEqual(["sessions"]);
  expect(await fs.readdir(join(root, "sessions", saved.id))).toEqual(["session.json"]);
});
it("does not build the search cache on list", async () => {
  await store.create(input);
  await store.list();
  const read = vi.spyOn(fs, "readFile");
  await store.search("prompt");
  expect(read).toHaveBeenCalledOnce();
  read.mockClear();
  await store.search("prompt");
  expect(read).not.toHaveBeenCalled();
});
it("updates cached text on create and write, including new user messages and failed replies", async () => {
  expect(await store.search("answer")).toEqual({ results: [], more: false });
  const saved = await store.create(input);
  saved.messages[0].text = "Caller mutation";
  const read = vi.spyOn(fs, "readFile");
  expect(ids(await store.search("prompt"))).toEqual([saved.id]);
  expect(read).not.toHaveBeenCalled();
  await store.appendMessage(saved.id, { ...message, failed: true });
  expect(read).toHaveBeenCalledOnce();
  read.mockClear();
  expect(ids(await store.search("answer"))).toEqual([saved.id]);
  expect(read).not.toHaveBeenCalled();
  const updated = await store.appendUserMessage(saved.id, "Follow up");
  updated.messages.at(-1)!.text = "Caller mutation";
  read.mockClear();
  expect(ids(await store.search("follow up"))).toEqual([saved.id]);
  expect(read).not.toHaveBeenCalled();
});
it("keeps cached search text unchanged after a failed write", async () => {
  const saved = await store.create(input);
  await store.search("prompt");
  vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("write failed"));
  await expect(store.appendMessage(saved.id, message)).rejects.toThrow("write failed");
  expect(await store.search("answer")).toEqual({ results: [], more: false });
  expect(ids(await store.search("prompt"))).toEqual([saved.id]);
});
it("drops the cache on clear and searches newly created sessions", async () => {
  await store.create(input);
  await store.search("prompt");
  await store.clear();
  expect(await store.search("prompt")).toEqual({ results: [], more: false });
  const saved = await store.create(input);
  expect(ids(await store.search("prompt"))).toEqual([saved.id]);
});
it("skips malformed, unreadable and symlinked session files like list", async () => {
  const saved = await save(1);
  for (const [id, content] of [
    ["bad-json", "{"],
    ["bad-session", "{}"],
  ]) {
    const folder = join(root, "sessions", id);
    await fs.mkdir(folder);
    await fs.writeFile(join(folder, "session.json"), content);
  }
  await fs.mkdir(join(root, "sessions", "unreadable", "session.json"), { recursive: true });
  await fs.symlink(join(root, "sessions", saved.id), join(root, "sessions", "linked"));
  await fs.mkdir(join(root, "sessions", "file-link"));
  await fs.symlink(
    join(root, "sessions", saved.id, "session.json"),
    join(root, "sessions", "file-link", "session.json"),
  );
  expect(ids(await store.search("token"))).toEqual([saved.id]);
  expect((await store.list()).map((item) => item.id)).toEqual([saved.id]);
});
it("orders by updatedAt with stable ID ties and moves updated sessions first", async () => {
  const first = await save(1);
  const second = await save(2);
  const tie = await save(3, "Find this token", { updatedAt: second.updatedAt });
  expect(ids(await store.search("token"))).toEqual([second.id, tie.id, first.id]);
  await store.appendMessage(first.id, message);
  expect(ids(await store.search("token"))).toEqual([first.id, second.id, tie.id]);
});
it.each([0, 1, 50, 51, 60])(
  "returns at most 50 rows and an accurate more flag for %i matches",
  async (count) => {
    const sessions = await Promise.all(Array.from({ length: count }, (_, index) => save(index)));
    const result = await store.search("token");
    expect(ids(result)).toEqual(
      sessions
        .reverse()
        .slice(0, 50)
        .map((session) => session.id),
    );
    expect(result.more).toBe(count > 50);
  },
);
it("stops reading uncached sessions after the 51st match", async () => {
  const sessions = await Promise.all(Array.from({ length: 60 }, (_, index) => save(index)));
  store = new SessionFileStore(root, 0);
  await store.search("absent");
  const read = vi.spyOn(fs, "readFile");
  const result = await store.search("token");
  expect(result.results).toHaveLength(50);
  expect(result.more).toBe(true);
  expect(read.mock.calls.map(([path]) => path)).toEqual(
    sessions
      .reverse()
      .slice(0, 51)
      .map((session) => join(root, "sessions", session.id, "session.json")),
  );
});
it("caps original and folded text at 32 Mi characters by default and prioritizes newest sessions under an injected cap", async () => {
  expect(SESSION_SEARCH_CACHE_CHARACTERS).toBe(32 * 1024 * 1024);
  const old = await save(1, "old token");
  const newest = await save(2, "new token");
  const oversized = await save(3, "long token ".repeat(30));
  store = new SessionFileStore(root, 42);
  await store.search("absent");
  const read = vi.spyOn(fs, "readFile");
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(ids(await store.search("token"))).toEqual([oversized.id, newest.id, old.id]);
    expect(read.mock.calls.map(([path]) => path)).toEqual(
      [oversized, old].map((session) => join(root, "sessions", session.id, "session.json")),
    );
    read.mockClear();
  }
});
it("rebalances the cap on create and write and caches eligible older text on its next read", async () => {
  const old = await save(1, "old token");
  store = new SessionFileStore(root, 42);
  await store.search("token");
  const newest = await store.create({ ...input, text: "new token" }, ["notice".repeat(100)]);
  const read = vi.spyOn(fs, "readFile");
  expect(ids(await store.search("token"))).toEqual([newest.id, old.id]);
  expect(read).toHaveBeenCalledExactlyOnceWith(
    join(root, "sessions", old.id, "session.json"),
    "utf8",
  );
  await store.appendMessage(newest.id, message);
  read.mockClear();
  expect(ids(await store.search("answer"))).toEqual([newest.id]);
  expect(read).toHaveBeenCalledTimes(2);
  read.mockClear();
  expect(ids(await store.search("token"))).toEqual([newest.id, old.id]);
  expect(read).toHaveBeenCalledExactlyOnceWith(
    join(root, "sessions", newest.id, "session.json"),
    "utf8",
  );
});
it("skips uncached sessions that become unreadable", async () => {
  const saved = await save(1);
  store = new SessionFileStore(root, 0);
  await store.search("token");
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), "{");
  expect(await store.search("token")).toEqual({ results: [], more: false });
});
it("serializes searches with appends and clearing", async () => {
  const saved = await store.create(input);
  await store.search("answer");
  const append = store.appendMessage(saved.id, message);
  const search = store.search("answer");
  const clear = store.clear();
  await append;
  expect(ids(await search)).toEqual([saved.id]);
  await clear;
  expect(await store.search("answer")).toEqual({ results: [], more: false });
});
it.each([null, 42, {}, "", "a", "  a ", "x".repeat(201)])(
  "rejects an invalid query before reading files: %#",
  async (query) => {
    const read = vi.spyOn(fs, "readFile");
    await expect(async () => store.search(query)).rejects.toMatchObject({ code: "invalid" });
    expect(read).not.toHaveBeenCalled();
  },
);

it("cancels a running scan and skips superseded queued searches while keeping writes serialized", async () => {
  await Promise.all(Array.from({ length: 6 }, (_, index) => save(index)));
  let onYield: (() => void) | undefined;
  const yieldSearch = vi.fn(async () => {
    onYield?.();
  });
  store = new SessionFileStore(root, SESSION_SEARCH_CACHE_CHARACTERS, yieldSearch);
  await store.search("absent");
  const match = vi.spyOn(searchMatching, "matchSessionSearch");
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (now += 4));
  let skipped: Promise<Awaited<ReturnType<typeof store.search>>>;
  let latest: Promise<Awaited<ReturnType<typeof store.search>>>;
  let append: ReturnType<typeof store.appendMessage>;
  onYield = () => {
    onYield = undefined;
    expect(match).toHaveBeenCalledTimes(1);
    skipped = store.search("token");
    append = store.appendMessage("saved-005", message);
    latest = store.search("answer");
  };
  expect(await store.search("token")).toEqual({ results: [], more: false });
  expect(await skipped!).toEqual({ results: [], more: false });
  await append!;
  expect(ids(await latest!)).toEqual(["saved-005"]);
  expect(match).toHaveBeenCalledTimes(7);
  expect(yieldSearch).toHaveBeenCalled();
});
it("counts lowercase expansions against the cache cap", async () => {
  const saved = await save(1, "İİ", { title: "Hi" });
  store = new SessionFileStore(root, 9);
  await store.search("absent");
  const read = vi.spyOn(fs, "readFile");
  expect(ids(await store.search("İİ"))).toEqual([saved.id]);
  expect(read).toHaveBeenCalledOnce();
});
