import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { normalizeSession, type SessionMessage } from "../src/sessions/session.js";

let root: string;
let store: SessionFileStore;
const input = { agentId: "ada", agentName: "Ada", agentBackend: "claude" as const, text: "Hello" };
const message = (id = "reply"): SessionMessage => ({ id, role: "agent", text: "Answer", createdAt: "2026-01-01T00:00:00.000Z" });
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-sessions-")); store = new SessionFileStore(root); await store.initialize(); });
afterEach(async () => { vi.useRealTimers(); await fs.rm(root, { recursive: true, force: true }); });

it("creates a private session, snapshots the agent and trims the title with a first-message preview", async () => {
  const text = "  " + "a".repeat(130) + "  ";
  const session = await store.create({ ...input, text, projectId: "app" });
  expect(session).toMatchObject({ agentName: "Ada", agentId: "ada", agentBackend: "claude", projectId: "app", title: "a".repeat(60) });
  expect(session.messages).toEqual([{ id: expect.any(String), role: "user", text, createdAt: session.createdAt }]);
  expect(await store.get(session.id)).toEqual(session);
  expect(await store.list()).toEqual([{ id: session.id, agentId: "ada", agentName: "Ada", projectId: "app", title: session.title,
    preview: text.slice(0, 120), updatedAt: session.updatedAt }]);
  expect((await fs.stat(join(root, "sessions", session.id, "session.json"))).mode & 0o777).toBe(0o600);
});
it("serializes appends and ID changes, preserves the first preview, and sorts newest updates first", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await store.create(input);
  vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
  const second = await store.create(input);
  expect((await store.list()).map((item) => item.id)).toEqual([second.id, first.id]);
  vi.setSystemTime(new Date("2026-01-03T00:00:00.000Z"));
  await Promise.all([store.appendMessage(first.id, message("one")), store.setCliSessionId(first.id, "thread-id"), store.appendMessage(first.id, message("two"))]);
  expect((await store.get(first.id)).messages.map((message) => message.id)).toEqual([first.messages[0].id, "one", "two"]);
  expect((await store.get(first.id)).cliSessionId).toBe("thread-id");
  expect((await store.list()).map((item) => item.id)).toEqual([first.id, second.id]);
  expect((await store.list())[0].preview).toBe("Hello");
  expect(await fs.readdir(join(root, "sessions"))).toHaveLength(2);
});
it("skips malformed folders and symlinks and sweeps unfinished writes", async () => {
  const saved = await store.create(input);
  for (const [name, text] of [["bad-json", "{"], ["bad-shape", "{}"]]) {
    await fs.mkdir(join(root, "sessions", name)); await fs.writeFile(join(root, "sessions", name, "session.json"), text);
  }
  await fs.symlink(join(root, "sessions", saved.id), join(root, "sessions", "linked"));
  await fs.mkdir(join(root, "sessions", ".tmp-old"));
  await store.initialize();
  expect((await store.list()).map((item) => item.id)).toEqual([saved.id]);
  await expect(store.get("linked")).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readdir(join(root, "sessions"))).not.toContain(".tmp-old");
});
it("rejects a symlinked session file without writing through it", async () => {
  const saved = await store.create(input);
  const target = join(root, "target");
  await fs.writeFile(target, "private");
  const file = join(root, "sessions", saved.id, "session.json");
  await fs.unlink(file); await fs.symlink(target, file);
  await expect(store.appendMessage(saved.id, message())).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readFile(target, "utf8")).toBe("private");
  expect(await store.list()).toEqual([]);
});
it.each([undefined, null, "", "../escape", "/absolute", "Upper", "a--b", "a".repeat(65)])("rejects unsafe ids %s", async (id) => {
  await expect(async () => store.get(id)).rejects.toMatchObject({ code: "invalid" });
  await expect(async () => store.appendMessage(id, message())).rejects.toMatchObject({ code: "invalid" });
  await expect(async () => store.setCliSessionId(id, "thread")).rejects.toMatchObject({ code: "invalid" });
});
it.each([["empty", ""], ["blank", "   "], ["long", "x".repeat(20_001)]])("rejects %s user text", async (_name, text) => {
  await expect(async () => store.create({ ...input, text })).rejects.toMatchObject({ code: "invalid" });
});
it("enforces reply and message-count limits while accepting their boundaries", async () => {
  const saved = await store.create({ ...input, text: "x".repeat(20_000) });
  await store.appendMessage(saved.id, { ...message(), text: "x".repeat(200_000) });
  await expect(async () => store.appendMessage(saved.id, { ...message("too-long"), text: "x".repeat(200_001) })).rejects.toMatchObject({ code: "invalid" });
  const full = { ...saved, messages: Array.from({ length: 1000 }, (_, index) => message(`reply-${index}`)) };
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(full));
  expect((await store.get(saved.id)).messages).toHaveLength(1000);
  await expect(store.appendMessage(saved.id, message("overflow"))).rejects.toMatchObject({ code: "invalid" });
  expect(() => normalizeSession({ ...full, messages: [...full.messages, message("overflow")] })).toThrow("invalid");
});
it.each(["--flag", "a b", "../id", "x\nsecret", "x".repeat(201)])("rejects invalid CLI session id %s", async (id) => {
  const saved = await store.create(input);
  await expect(async () => store.setCliSessionId(saved.id, id)).rejects.toMatchObject({ code: "invalid" });
});
