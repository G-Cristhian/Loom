import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import {
  cacheSessionSummary,
  normalizeSession,
  readSessionSummary,
  sessionSummary,
  type Session,
} from "../src/sessions/session.js";
import { normalizeSessionTag, normalizeSessionTags } from "../src/sessions/session-tags.js";

const old: Session = {
  id: "session",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  title: "Hello",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  messages: [],
};
const invalid: unknown[] = [
  null,
  false,
  1,
  "draft",
  {},
  [null],
  [1],
  [[]],
  [""],
  ["   "],
  ["bad,tag"],
  ["bad\ntag"],
  ["bad\ttag"],
  ["\u0000draft"],
  ["draft\u007f"],
  ["draft\u0085"],
  ["x".repeat(33)],
  Array(21).fill("draft"),
];

it("trims and collapses whitespace, preserving first spelling and entered order", () => {
  const input = [" Client   X ", "DRAFT", "client x", " bug\u00a0\u00a0fix ", "draft", "Bug Fix"];
  expect(normalizeSessionTags(input)).toEqual(["Client X", "DRAFT", "bug fix"]);
  expect(normalizeSession({ ...old, tags: input }).tags).toEqual(["Client X", "DRAFT", "bug fix"]);
  expect(input[0]).toBe(" Client   X ");
});
it.each(invalid.map((tags) => ({ tags })))(
  "refuses malformed tags %# on both input and session load",
  ({ tags }) => {
    expect(() => normalizeSessionTags(tags)).toThrow("invalid");
    expect(() => normalizeSession({ ...old, tags })).toThrow("invalid");
  },
);
it("accepts the length and count boundaries, and omits absent and empty tags", () => {
  const tags = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(32, "x"));
  expect(normalizeSession({ ...old, tags }).tags).toEqual(tags);
  expect(normalizeSession(old)).toEqual(old);
  expect(normalizeSession({ ...old, tags: [] })).not.toHaveProperty("tags");
  expect(() => normalizeSessionTags(undefined)).toThrow("invalid");
});
it("copies tags into and out of cached summaries without sharing mutable arrays", () => {
  const session = { ...old, tags: ["Draft"] };
  const cached = cacheSessionSummary(session);
  session.tags.push("later");
  const summary = readSessionSummary(cached);
  expect(summary.tags).toEqual(["Draft"]);
  summary.tags!.push("changed");
  expect(readSessionSummary(cached).tags).toEqual(["Draft"]);
  expect(sessionSummary(old)).not.toHaveProperty("tags");
});

let root: string;
let store: SessionFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-tags-"));
  store = new SessionFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const create = () =>
  store.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "Hello" });

it("saves tags, refreshes warm summary and search caches, and keeps dates and list order", async () => {
  const saved = await create();
  await create();
  const order = (await store.list()).map((item) => item.id);
  await store.search("hello");
  const file = join(root, "sessions", saved.id, "session.json");
  await fs.writeFile(file, JSON.stringify({ ...saved, title: "Disk title" }));
  const updated = await store.setTags(saved.id, [" Draft ", "draft", "Bug"]);
  expect(updated).toEqual({ ...saved, title: "Disk title", tags: ["Draft", "Bug"] });
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(updated);
  expect(await new SessionFileStore(root).get(saved.id)).toEqual(updated);
  const read = vi.spyOn(fs, "readFile");
  const listed = await store.list();
  expect(listed.map((item) => item.id)).toEqual(order);
  expect(listed.find((item) => item.id === saved.id)).toEqual(sessionSummary(updated));
  expect((await store.search("Disk title")).results.map((item) => item.id)).toEqual([saved.id]);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  await store.setTags(saved.id, []);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).not.toHaveProperty("tags");
  expect((await store.list()).find((item) => item.id === saved.id)).not.toHaveProperty("tags");
});
it("serializes tag edits with every turn write and removes tags without resurrecting them", async () => {
  const saved = await create();
  const usage = { tokensIn: 1, tokensOut: 2, model: "fixture" };
  await Promise.all([
    store.setTags(saved.id, ["draft"]),
    store.appendUserMessage(saved.id, "Next"),
    store.appendMessage(saved.id, {
      id: "reply",
      role: "agent",
      text: "Reply",
      createdAt: saved.createdAt,
    }),
    store.setCliSessionId(saved.id, "thread"),
    store.recordUsage(saved.id, usage),
  ]);
  expect(await store.get(saved.id)).toMatchObject({
    tags: ["draft"],
    cliSessionId: "thread",
    usage,
  });
  await Promise.all([
    store.setTags(saved.id, []),
    store.setCliSessionId(saved.id, "next-thread"),
    store.recordUsage(saved.id, usage),
  ]);
  expect(await store.get(saved.id)).not.toHaveProperty("tags");
});
it("rejects unknown sessions and invalid edits without writing", async () => {
  const saved = await create();
  await expect(store.setTags("missing", ["draft"])).rejects.toMatchObject({ code: "invalid" });
  for (const tags of invalid) expect(() => store.setTags(saved.id, tags)).toThrow("invalid");
  expect(() => store.setTags("../bad", [])).toThrow("invalid");
  expect(await store.get(saved.id)).toEqual(saved);
});

it.each(["\u200b", "bug\u200b", "\u202ebug"])(
  "rejects format characters in %j, including invisible duplicate variants",
  (tag) => {
    expect(() => normalizeSessionTags(["bug", tag])).toThrow("invalid");
  },
);
it("bounds raw input before normalization and character checks", () => {
  expect(normalizeSessionTag(" ".repeat(253) + "bug")).toBe("bug");
  for (const input of [" ".repeat(254) + "bug", "\n" + "x".repeat(256)]) {
    expect(() => normalizeSessionTag(input)).toThrow(
      expect.objectContaining({ reason: "tooLong" }),
    );
  }
});
