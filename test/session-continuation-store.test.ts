import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import {
  MAX_CONTINUATION_CONTEXT,
  normalizeSession,
  sessionInput,
} from "../src/sessions/session.js";

let root: string;
let store: SessionFileStore;
const input = {
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude" as const,
  text: "New prompt",
};
const previous = {
  sessionId: "earlier",
  title: "Earlier title",
  context: "User:\nHello\n\nAda:\nAnswer",
};
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-continuation-store-"));
  store = new SessionFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

it("round-trips the snapshot in the first write and preserves it through all session writes", async () => {
  const saved = await store.create({ ...input, continuedFrom: previous });
  const file = join(root, "sessions", saved.id, "session.json");
  expect(JSON.parse(await fs.readFile(file, "utf8")).continuedFrom).toEqual(previous);
  expect(await new SessionFileStore(root).get(saved.id)).toEqual(saved);
  await store.appendMessage(
    saved.id,
    { id: "reply", role: "agent", text: "New answer", createdAt: saved.createdAt },
    "thread",
  );
  await store.appendUserMessage(saved.id, "Next prompt");
  await store.setCliSessionId(saved.id, "new-thread");
  await store.recordUsage(saved.id, { tokensIn: 2, tokensOut: 1, model: "fixture" });
  expect((await store.get(saved.id)).continuedFrom).toEqual(previous);
  expect((await store.list())[0]).not.toHaveProperty("continuedFrom");
  expect((await store.search("New answer")).results.map((item) => item.id)).toEqual([saved.id]);
});

it("loads an older session unchanged and accepts empty or maximum-length context", async () => {
  const saved = await store.create(input);
  expect(await store.get(saved.id)).toEqual(saved);
  expect(normalizeSession(saved)).not.toHaveProperty("continuedFrom");
  for (const context of ["", "x".repeat(MAX_CONTINUATION_CONTEXT)]) {
    const continuation = { ...previous, title: "  Earlier title  ", context };
    expect(normalizeSession({ ...saved, continuedFrom: continuation }).continuedFrom).toEqual({
      ...previous,
      context,
    });
  }
});

it.each([
  null,
  false,
  [],
  "earlier",
  {},
  { ...previous, sessionId: undefined },
  { ...previous, sessionId: 42 },
  { ...previous, sessionId: "../bad" },
  { ...previous, sessionId: "Upper" },
  { ...previous, sessionId: "" },
  { ...previous, title: undefined },
  { ...previous, title: 42 },
  { ...previous, title: " " },
  { ...previous, title: "x".repeat(61) },
  { ...previous, title: "Bad\ntitle" },
  { ...previous, context: undefined },
  { ...previous, context: 42 },
  { ...previous, context: {} },
  { ...previous, context: "x".repeat(MAX_CONTINUATION_CONTEXT + 1) },
])("rejects a malformed stored snapshot %#", async (continuedFrom) => {
  const saved = await store.create(input);
  const malformed = { ...saved, continuedFrom };
  expect(() => normalizeSession(malformed)).toThrow("invalid");
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(malformed));
  await expect(store.get(saved.id)).rejects.toMatchObject({ code: "invalid" });
  expect(await new SessionFileStore(root).list()).toEqual([]);
});

it("validates optional continuation input without adding it to old inputs", () => {
  const request = { agentId: "ada", text: "New prompt" };
  expect(sessionInput(request)).toEqual(request);
  expect(sessionInput({ ...request, continueFrom: "earlier" })).toEqual({
    ...request,
    continueFrom: "earlier",
  });
  for (const continueFrom of [null, 42, [], {}, "", "../bad", "Upper", "a--b"]) {
    expect(() => sessionInput({ ...request, continueFrom })).toThrow("invalid");
  }
});
