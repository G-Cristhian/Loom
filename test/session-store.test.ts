import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RUN_TIMEOUT_MS, RUN_TIMEOUT_GRACE_MS } from "../src/turn-timeouts.js";
import { SessionFileStore } from "../src/session-files.js";
import {
  MAX_NOTICE_TEXT,
  normalizeMessage,
  normalizeSession,
  sessionAtLimit,
  sessionSummary,
  type SessionMessage,
} from "../src/sessions/session.js";

let root: string;
let store: SessionFileStore;
const input = { agentId: "ada", agentName: "Ada", agentBackend: "claude" as const, text: "Hello" };
const message = (id = "reply"): SessionMessage => ({
  id,
  role: "agent",
  text: "Answer",
  createdAt: "2026-01-01T00:00:00.000Z",
});
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-sessions-"));
  store = new SessionFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

it("creates a private session, snapshots the agent and trims the title with a first-message preview", async () => {
  const text = "  " + "a".repeat(130) + "  ";
  const session = await store.create({ ...input, text, projectId: "app" });
  expect(session).toMatchObject({
    agentName: "Ada",
    agentId: "ada",
    agentBackend: "claude",
    projectId: "app",
    title: "a".repeat(60),
  });
  expect(session.messages).toEqual([
    { id: expect.any(String), role: "user", text, createdAt: session.createdAt },
  ]);
  expect(await store.get(session.id)).toEqual(session);
  expect(await store.list()).toEqual([
    {
      id: session.id,
      agentId: "ada",
      agentName: "Ada",
      projectId: "app",
      title: session.title,
      preview: text.slice(0, 120),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      runs: [],
    },
  ]);
  expect((await fs.stat(join(root, "sessions", session.id, "session.json"))).mode & 0o777).toBe(
    0o600,
  );
});
it("serializes appends and ID changes, preserves the first preview, and sorts newest updates first", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await store.create(input);
  vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
  const second = await store.create(input);
  expect((await store.list()).map((item) => item.id)).toEqual([second.id, first.id]);
  vi.setSystemTime(new Date("2026-01-03T00:00:00.000Z"));
  await Promise.all([
    store.appendMessage(first.id, message("one")),
    store.setCliSessionId(first.id, "thread-id"),
    store.appendMessage(first.id, message("two")),
  ]);
  expect((await store.get(first.id)).messages.map((message) => message.id)).toEqual([
    first.messages[0].id,
    "one",
    "two",
  ]);
  expect((await store.get(first.id)).cliSessionId).toBe("thread-id");
  expect((await store.list()).map((item) => item.id)).toEqual([first.id, second.id]);
  expect((await store.list())[0].preview).toBe("Hello");
  expect(await fs.readdir(join(root, "sessions"))).toHaveLength(2);
});
it("skips malformed folders and symlinks and sweeps unfinished writes", async () => {
  const saved = await store.create(input);
  for (const [name, text] of [
    ["bad-json", "{"],
    ["bad-shape", "{}"],
  ]) {
    await fs.mkdir(join(root, "sessions", name));
    await fs.writeFile(join(root, "sessions", name, "session.json"), text);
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
  await fs.unlink(file);
  await fs.symlink(target, file);
  await expect(store.appendMessage(saved.id, message())).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readFile(target, "utf8")).toBe("private");
  expect(await store.list()).toEqual([]);
});
it.each([undefined, null, "", "../escape", "/absolute", "Upper", "a--b", "a".repeat(65)])(
  "rejects unsafe ids %s",
  async (id) => {
    await expect(async () => store.get(id)).rejects.toMatchObject({ code: "invalid" });
    await expect(async () => store.appendMessage(id, message())).rejects.toMatchObject({
      code: "invalid",
    });
    await expect(async () => store.setCliSessionId(id, "thread")).rejects.toMatchObject({
      code: "invalid",
    });
  },
);
it.each([
  ["empty", ""],
  ["blank", "   "],
  ["long", "x".repeat(20_001)],
])("rejects %s user text", async (_name, text) => {
  await expect(async () => store.create({ ...input, text })).rejects.toMatchObject({
    code: "invalid",
  });
});
it("enforces reply and message-count limits while accepting their boundaries", async () => {
  const saved = await store.create({ ...input, text: "x".repeat(20_000) });
  await store.appendMessage(saved.id, { ...message(), text: "x".repeat(200_000) });
  await expect(async () =>
    store.appendMessage(saved.id, { ...message("too-long"), text: "x".repeat(200_001) }),
  ).rejects.toMatchObject({ code: "invalid" });
  const full = {
    ...saved,
    messages: Array.from({ length: 1000 }, (_, index) => message(`reply-${index}`)),
  };
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), JSON.stringify(full));
  expect((await store.get(saved.id)).messages).toHaveLength(1000);
  await expect(store.appendMessage(saved.id, message("overflow"))).rejects.toMatchObject({
    code: "invalid",
  });
  expect(() =>
    normalizeSession({ ...full, messages: [...full.messages, message("overflow")] }),
  ).toThrow("invalid");
});
it.each(["--flag", "a b", "../id", "x\nsecret", "x".repeat(201)])(
  "rejects invalid CLI session id %s",
  async (id) => {
    const saved = await store.create(input);
    await expect(async () => store.setCliSessionId(saved.id, id)).rejects.toMatchObject({
      code: "invalid",
    });
  },
);

it("caches summaries on first list and updates them on create and append without rereading transcripts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await store.create(input);
  const read = vi.spyOn(fs, "readFile");
  try {
    expect((await store.list()).map((item) => item.id)).toEqual([first.id]);
    expect(read).toHaveBeenCalledOnce();
    read.mockClear();
    const rows = await store.list();
    rows[0].title = "Caller mutation";
    expect((await store.list())[0].title).toBe("Hello");
    expect(read).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
    const second = await store.create({ ...input, text: "Second" });
    expect(await store.list()).toHaveLength(2);
    expect(read).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-01-03T00:00:00.000Z"));
    await store.appendMessage(first.id, message(), "thread");
    expect(read).toHaveBeenCalledOnce();
    read.mockClear();
    expect((await store.list()).map((item) => item.id)).toEqual([first.id, second.id]);
    expect(read).not.toHaveBeenCalled();
    const restarted = new SessionFileStore(root);
    expect(await restarted.list()).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
  }
});
it("copies usage into summaries loaded from disk and isolates callers from the cached usage", async () => {
  const saved = await store.create(input);
  const usage = { tokensIn: 12, tokensOut: 3, model: "fixture-model", estimatedCost: 0.1 };
  await store.recordUsage(saved.id, usage);
  const reopened = new SessionFileStore(root);
  const rows = await reopened.list();
  expect(rows[0].usage).toEqual(usage);
  rows[0].usage!.tokensIn = 999;
  rows[0].usage!.estimatedCost = 999;
  rows[0].usage!.model = "changed";
  const read = vi.spyOn(fs, "readFile");
  try {
    expect((await reopened.list())[0].usage).toEqual(usage);
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
  expect((await reopened.get(saved.id)).usage).toEqual(usage);
  const full = await reopened.get(saved.id);
  const summary = sessionSummary(full);
  summary.usage!.tokensOut = 999;
  expect(full.usage).toEqual(usage);
});

it("ages a cached unanswered run without reading or writing session files and isolates returned runs", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.parse("2026-03-10T12:00:00.000Z");
  vi.setSystemTime(now);
  const saved = await store.create(input);
  const file = join(root, "sessions", saved.id, "session.json");
  const before = await fs.readFile(file, "utf8");
  const reopened = new SessionFileStore(root);
  const write = vi.spyOn(fs, "writeFile");
  const read = vi.spyOn(fs, "readFile");
  try {
    expect((await reopened.list())[0]).toMatchObject({ createdAt: saved.createdAt, runs: [] });
    expect(read).toHaveBeenCalledOnce();
    read.mockClear();
    vi.setSystemTime(now + RUN_TIMEOUT_MS);
    expect((await reopened.list())[0].runs).toEqual([]);
    vi.setSystemTime(now + RUN_TIMEOUT_MS + RUN_TIMEOUT_GRACE_MS - 1);
    expect((await reopened.list())[0].runs).toEqual([]);
    vi.setSystemTime(now + RUN_TIMEOUT_MS + RUN_TIMEOUT_GRACE_MS);
    const rows = await reopened.list();
    expect(rows[0].runs).toEqual([{ started: saved.createdAt, failed: true }]);
    expect(rows[0]).not.toHaveProperty("usage");
    rows[0].runs[0].failed = false;
    rows[0].runs.push({ started: "changed", failed: false });
    expect((await reopened.list())[0].runs).toEqual([{ started: saved.createdAt, failed: true }]);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    write.mockRestore();
  }
  expect(await fs.readFile(file, "utf8")).toBe(before);
  expect(JSON.parse(before)).not.toHaveProperty("runs");
  await reopened.appendMessage(saved.id, {
    ...message(),
    createdAt: new Date(now + RUN_TIMEOUT_MS).toISOString(),
  });
  const replied = (await reopened.list())[0];
  expect(replied.runs).toEqual([
    { started: saved.createdAt, durationMs: RUN_TIMEOUT_MS, failed: false },
  ]);
  replied.runs[0].durationMs = 999;
  expect((await reopened.list())[0].runs[0].durationMs).toBe(RUN_TIMEOUT_MS);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).not.toHaveProperty("runs");
});

it("refreshes cached usage after recording, combined appends, CLI ID updates and user appends", async () => {
  const saved = await store.create(input);
  expect((await store.list())[0]).not.toHaveProperty("usage");
  const usage = { tokensIn: 12, tokensOut: 3, model: "fixture-model", estimatedCost: 0.1 };
  await store.recordUsage(saved.id, usage);
  expect((await store.list())[0].usage).toEqual(usage);
  const appended = await store.appendMessage(saved.id, message(), "thread", usage);
  const doubled = { ...usage, tokensIn: 24, tokensOut: 6, estimatedCost: 0.2 };
  expect((await store.list())[0].usage).toEqual(doubled);
  appended.usage!.tokensIn = 999;
  expect((await store.list())[0].usage).toEqual(doubled);
  await store.setCliSessionId(saved.id, "thread", usage);
  const tripled = { ...usage, tokensIn: 36, tokensOut: 9, estimatedCost: 0.3 };
  expect((await store.list())[0].usage).toEqual(tripled);
  await store.setCliSessionId(saved.id, "changed-thread");
  const userAppend = await store.appendUserMessage(saved.id, "Again");
  expect((await store.list())[0].usage).toEqual(tripled);
  userAppend.usage!.tokensOut = 999;
  expect((await store.list())[0].usage).toEqual(tripled);
  await store.appendMessage(saved.id, message("second-reply"));
  expect((await store.list())[0].usage).toEqual(tripled);
  await store.recordUsage(saved.id, { tokensIn: 1, tokensOut: 2, model: "unknown" });
  expect((await store.list())[0].usage).toEqual({ tokensIn: 37, tokensOut: 11, model: "unknown" });
});

it("does not refresh cached usage when persisting the update fails", async () => {
  const saved = await store.create(input);
  await store.recordUsage(saved.id, {
    tokensIn: 1,
    tokensOut: 2,
    model: "fixture-model",
    estimatedCost: 0,
  });
  const before = await store.list();
  const write = vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("write failed"));
  try {
    await expect(
      store.recordUsage(saved.id, { tokensIn: 3, tokensOut: 4, model: "unknown" }),
    ).rejects.toThrow("write failed");
    expect(await store.list()).toEqual(before);
  } finally {
    write.mockRestore();
  }
});

it("invalidates cached usage when session history is cleared", async () => {
  const saved = await store.create(input);
  await store.recordUsage(saved.id, {
    tokensIn: 1,
    tokensOut: 2,
    model: "fixture-model",
    estimatedCost: 0,
  });
  expect((await store.list())[0].usage).toBeDefined();
  await store.clear();
  expect(await store.list()).toEqual([]);
  const next = await store.create(input);
  expect(await store.list()).toEqual([sessionSummary(next)]);
  expect((await store.list())[0]).not.toHaveProperty("usage");
});
it("writes compact JSON and saves replies and changed CLI IDs atomically without a comparison read", async () => {
  const saved = await store.create(input);
  const write = vi.spyOn(fs, "writeFile");
  const read = vi.spyOn(fs, "readFile");
  try {
    await store.appendMessage(saved.id, message(), "new-thread");
    expect(write).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    const content = write.mock.calls[0][1] as string;
    expect(content).toBe(JSON.stringify(JSON.parse(content)));
    expect(JSON.parse(content)).toMatchObject({
      cliSessionId: "new-thread",
      messages: [saved.messages[0], message()],
    });
    await store.setCliSessionId(saved.id, "new-thread");
    expect(write).toHaveBeenCalledOnce();
    await store.setCliSessionId(saved.id, "changed-thread");
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    write.mockRestore();
    read.mockRestore();
  }
});
it("rejects control characters in stored names and titles while keeping multiline message text", async () => {
  const saved = await store.create({ ...input, text: "First line\nSecond line\tTab" });
  expect(saved.title).toBe("First line Second line Tab");
  expect(saved.messages[0].text).toBe("First line\nSecond line\tTab");
  for (const field of ["agentName", "title"] as const) {
    for (const control of ["\n", "\t", "\u0000", "\u007f", "\u009f"]) {
      expect(() => normalizeSession({ ...saved, [field]: `Before${control}after` })).toThrow(
        "invalid",
      );
    }
  }
});
it("creates the workspace safely at startup and refuses a symlink", async () => {
  const workspace = await store.ensureWorkspace();
  expect(workspace).toBe(join(root, "session-workspace"));
  expect((await fs.stat(workspace)).isDirectory()).toBe(true);
  await fs.rmdir(workspace);
  await fs.mkdir(join(root, "target"));
  await fs.symlink(join(root, "target"), workspace);
  await expect(store.ensureWorkspace()).rejects.toMatchObject({ code: "storage" });
});

it("clears every session folder, including malformed ones, and leaves workspace and other data alone", async () => {
  await store.create(input);
  await store.create(input);
  expect(await store.list()).toHaveLength(2);
  await fs.mkdir(join(root, "sessions", "not a valid id"));
  await fs.writeFile(join(root, "sessions", "not a valid id", "broken.json"), "broken");
  for (const name of ["session-workspace", "agents", "projects", "teams"]) {
    await fs.mkdir(join(root, name), { recursive: true });
    await fs.writeFile(join(root, name, "keep"), name);
  }
  await fs.writeFile(join(root, "settings.json"), "{}");
  await store.clear();
  expect(await fs.readdir(join(root, "sessions"))).toEqual([]);
  expect(await store.list()).toEqual([]);
  expect(await new SessionFileStore(root).list()).toEqual([]);
  for (const name of ["session-workspace", "agents", "projects", "teams"])
    expect(await fs.readFile(join(root, name, "keep"), "utf8")).toBe(name);
  expect(await fs.readFile(join(root, "settings.json"), "utf8")).toBe("{}");
  await store.clear();
  const created = store.create(input);
  const clearing = store.clear();
  await Promise.all([created, clearing]);
  expect(await store.list()).toEqual([]);
});

it("reports partial clearing failure and invalidates cached summaries so a retry can finish", async () => {
  const first = await store.create(input);
  await store.create(input);
  await store.list();
  const remove = fs.rm.bind(fs);
  const spy = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === join(root, "sessions", first.id)) throw new Error("private failure");
    return remove(path, options);
  });
  try {
    await expect(store.clear()).rejects.toMatchObject({ code: "storage", message: "storage" });
    expect((await store.list()).map((item) => item.id)).toEqual([first.id]);
  } finally {
    spy.mockRestore();
  }
  await store.clear();
  expect(await store.list()).toEqual([]);
});

it.each(["present", "missing"])(
  "clears Loom's Gemini transcripts when sessions are %s, preserving other Gemini files",
  async (sessions) => {
    if (sessions === "present") await store.create({ ...input, agentBackend: "gemini" });
    else await fs.rm(join(root, "sessions"), { recursive: true });
    const home = join(root, "gemini-home");
    const transcripts = join(home, ".gemini", "tmp");
    await fs.mkdir(join(transcripts, "project", "chats"), { recursive: true });
    await fs.writeFile(join(transcripts, "project", "chats", "session.json"), "fake transcript");
    const settings = join(home, "loom-system-settings.json");
    const userSettings = join(home, ".gemini", "settings.json");
    const otherTranscript = join(root, ".gemini", "tmp", "keep.json");
    await fs.mkdir(dirname(otherTranscript), { recursive: true });
    for (const path of [settings, userSettings, otherTranscript]) await fs.writeFile(path, "keep");
    await fs.symlink(dirname(otherTranscript), join(transcripts, "linked"), "dir");
    await store.clear();
    await expect(fs.lstat(transcripts)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await store.list()).toEqual([]);
    for (const path of [settings, userSettings, otherTranscript])
      expect(await fs.readFile(path, "utf8")).toBe("keep");
    await store.clear();
  },
);

it.each(["gemini-home", ".gemini", "tmp"])(
  "refuses a symlinked %s while clearing Gemini transcripts",
  async (name) => {
    const outside = await fs.mkdtemp(join(tmpdir(), "loom-other-gemini-"));
    try {
      const parts = ["gemini-home", ".gemini", "tmp"];
      const index = parts.indexOf(name);
      const transcript = join(
        outside,
        ...parts.slice(index + 1),
        "project",
        "chats",
        "session.json",
      );
      await fs.mkdir(dirname(transcript), { recursive: true });
      await fs.writeFile(transcript, "keep outside transcript");
      const link = join(root, ...parts.slice(0, index + 1));
      await fs.mkdir(dirname(link), { recursive: true });
      await fs.symlink(outside, link, "dir");
      await expect(store.clear()).rejects.toMatchObject({ code: "storage", message: "storage" });
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
      expect(await fs.readFile(transcript, "utf8")).toBe("keep outside transcript");
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  },
);

it("does not follow links while clearing and accepts a missing sessions folder", async () => {
  await fs.mkdir(join(root, "other"));
  await fs.writeFile(join(root, "other", "keep"), "keep");
  await fs.symlink(join(root, "other"), join(root, "sessions", "linked"));
  await fs.writeFile(join(root, "sessions", "keep-file"), "keep");
  await store.clear();
  expect(await fs.readdir(join(root, "sessions"))).toEqual(["keep-file"]);
  expect(await fs.readFile(join(root, "other", "keep"), "utf8")).toBe("keep");
  await fs.rm(join(root, "sessions"), { recursive: true });
  await store.clear();
  expect(await store.list()).toEqual([]);
});

it("round trips notices before user text, ignores them in previews, and counts them toward the session limit", async () => {
  const saved = await store.create(input, ["Skipped a file", "Skipped another file"]);
  expect(saved.messages.map(({ role, text }) => ({ role, text }))).toEqual([
    { role: "notice", text: "Skipped a file" },
    { role: "notice", text: "Skipped another file" },
    { role: "user", text: "Hello" },
  ]);
  expect(await new SessionFileStore(root).get(saved.id)).toEqual(saved);
  expect(sessionSummary(saved).preview).toBe("Hello");
  expect(sessionSummary({ ...saved, messages: saved.messages.slice(0, 2) }).preview).toBe("");
  const next = await store.appendUserMessage(saved.id, "Again", ["Another skipped file"]);
  expect(next.messages.slice(-2).map(({ role, text }) => ({ role, text }))).toEqual([
    { role: "notice", text: "Another skipped file" },
    { role: "user", text: "Again" },
  ]);
  expect((await store.list())[0].preview).toBe("Hello");
  const notices = Array.from({ length: 998 }, (_, i) => ({
    id: `notice-${i}`,
    text: "Notice",
    createdAt: saved.createdAt,
    role: "notice" as const,
  }));
  expect(sessionAtLimit({ ...saved, messages: notices })).toBe(false);
  expect(sessionAtLimit({ ...saved, messages: notices }, 1)).toBe(true);
  expect(sessionAtLimit({ ...saved, messages: [...notices, message("user")] })).toBe(true);
});

it("validates notice text and metadata and forbids the failed field", () => {
  const notice = { ...message(), role: "notice" as const, text: "x".repeat(MAX_NOTICE_TEXT) };
  expect(normalizeMessage(notice)).toEqual(notice);
  for (const invalid of [
    { text: "" },
    { text: " " },
    { text: 1 },
    { text: "x".repeat(MAX_NOTICE_TEXT + 1) },
    { id: "../unsafe" },
    { createdAt: "bad" },
    { failed: true },
    { failed: false },
  ]) {
    expect(() => normalizeMessage({ ...notice, ...invalid })).toThrow("invalid");
  }
});

it("omits repeated notices and text already in the session before appending the user", async () => {
  const saved = await store.create(input, ["Already seen"]);
  const next = await store.appendUserMessage(saved.id, "Again", [
    "Already seen",
    input.text,
    "New notice",
    "New notice",
  ]);
  expect(
    next.messages.slice(saved.messages.length).map(({ role, text }) => ({ role, text })),
  ).toEqual([
    { role: "notice", text: "New notice" },
    { role: "user", text: "Again" },
  ]);
  expect(await store.get(saved.id)).toEqual(next);
});

it("loads old session files with usage absent and never writes a zero placeholder", async () => {
  const saved = await store.create(input);
  expect(saved).not.toHaveProperty("usage");
  await store.appendMessage(saved.id, message());
  const file = join(root, "sessions", saved.id, "session.json");
  expect(JSON.parse(await fs.readFile(file, "utf8"))).not.toHaveProperty("usage");
  expect(await new SessionFileStore(root).get(saved.id)).not.toHaveProperty("usage");
});

it.each([
  { tokensIn: 12, tokensOut: 7, model: "claude-sonnet-5-5", estimatedCost: 0.000094 },
  { tokensIn: 12, tokensOut: 7, model: "claude-sonnet-4", estimatedCost: 0.000141 },
  { tokensIn: 12, tokensOut: 7, model: "unknown-model" },
  { tokensIn: 0, tokensOut: 0, model: "claude-sonnet-5-5", estimatedCost: 0 },
  { tokensIn: 12, tokensOut: 7, model: "m".repeat(200) },
])("round trips valid usage %# while preserving the rest of the session format", async (usage) => {
  const saved = await store.create(input);
  await store.recordUsage(saved.id, usage);
  const file = join(root, "sessions", saved.id, "session.json");
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ ...saved, usage });
  expect(await new SessionFileStore(root).get(saved.id)).toEqual({ ...saved, usage });
  await store.appendUserMessage(saved.id, "Next");
  await store.appendMessage(saved.id, message());
  await store.setCliSessionId(saved.id, "thread");
  expect((await store.get(saved.id)).usage).toEqual(usage);
});

const validUsage = {
  tokensIn: 12,
  tokensOut: 7,
  model: "claude-sonnet-5-5",
  estimatedCost: 0.000094,
};
const invalidUsages: unknown[] = [
  undefined,
  null,
  false,
  0,
  "bad",
  [],
  {},
  ...["tokensIn", "tokensOut"].flatMap((field) =>
    [
      undefined,
      null,
      -1,
      1.5,
      "12",
      true,
      {},
      [],
      NaN,
      Infinity,
      -Infinity,
      1e300,
      Number.MAX_SAFE_INTEGER + 1,
    ].map((value) => ({ ...validUsage, [field]: value })),
  ),
  ...[undefined, null, 42, "", "   ", "m".repeat(201), "model\nname"].map((model) => ({
    ...validUsage,
    model,
  })),
  ...[null, -1, "0.01", true, {}, [], NaN, Infinity, -Infinity].map((estimatedCost) => ({
    ...validUsage,
    estimatedCost,
  })),
];

it.each(invalidUsages)(
  "drops malformed stored usage %# without dropping the session",
  async (usage) => {
    const saved = await store.create(input);
    const file = join(root, "sessions", saved.id, "session.json");
    expect(normalizeSession({ ...saved, usage })).toEqual(saved);
    await fs.writeFile(file, JSON.stringify({ ...saved, usage }));
    expect(await new SessionFileStore(root).get(saved.id)).toEqual(saved);
    expect(await new SessionFileStore(root).list()).toEqual([sessionSummary(saved)]);
    await store.appendMessage(saved.id, message());
    expect(JSON.parse(await fs.readFile(file, "utf8"))).not.toHaveProperty("usage");
  },
);

it.each(["tokensIn", "tokensOut", "estimatedCost"])(
  "drops a non-finite stored %s parsed from valid JSON",
  async (field) => {
    const saved = await store.create(input);
    const file = join(root, "sessions", saved.id, "session.json");
    await fs.writeFile(
      file,
      JSON.stringify({ ...saved, usage: { ...validUsage, [field]: "overflow" } }).replace(
        '"overflow"',
        "1e400",
      ),
    );
    expect(await store.get(saved.id)).toEqual(saved);
  },
);

it("drops unknown usage keys when loading and writing", async () => {
  const saved = await store.create(input);
  const file = join(root, "sessions", saved.id, "session.json");
  await fs.writeFile(
    file,
    JSON.stringify({ ...saved, usage: { ...validUsage, extra: "discard", total_cost_usd: 999 } }),
  );
  expect((await store.get(saved.id)).usage).toEqual(validUsage);
  await store.appendMessage(saved.id, message());
  expect(JSON.parse(await fs.readFile(file, "utf8")).usage).toEqual(validUsage);
});

it("serializes concurrent usage additions and keeps unknown costs absent after reopening", async () => {
  const saved = await store.create(input);
  await Promise.all([
    store.recordUsage(saved.id, validUsage),
    store.recordUsage(saved.id, { tokensIn: 2, tokensOut: 3, model: "unknown" }),
  ]);
  const reopened = new SessionFileStore(root);
  await reopened.recordUsage(saved.id, validUsage);
  expect((await reopened.get(saved.id)).usage).toEqual({
    tokensIn: 26,
    tokensOut: 17,
    model: "claude-sonnet-5-5",
  });
});

it("trims models when loading stored usage and saving turn usage", async () => {
  const saved = await store.create(input);
  const file = join(root, "sessions", saved.id, "session.json");
  await fs.writeFile(
    file,
    JSON.stringify({ ...saved, usage: { ...validUsage, model: "claude-sonnet-5-5 " } }),
  );
  expect((await store.get(saved.id)).usage).toEqual(validUsage);
  await store.recordUsage(saved.id, {
    tokensIn: 0,
    tokensOut: 0,
    model: " claude-opus-5-5 ",
    estimatedCost: 0,
  });
  expect(JSON.parse(await fs.readFile(file, "utf8")).usage).toEqual({
    ...validUsage,
    model: "claude-opus-5-5",
  });
});

it.each(["tokensIn", "tokensOut"] as const)(
  "skips an overflowing %s addition without changing stored usage",
  async (field) => {
    const saved = await store.create(input);
    const previous = { ...validUsage, [field]: Number.MAX_SAFE_INTEGER };
    await store.recordUsage(saved.id, previous);
    const file = join(root, "sessions", saved.id, "session.json");
    const original = await fs.readFile(file, "utf8");
    const write = vi.spyOn(fs, "writeFile");
    try {
      const turn = { tokensIn: 1, tokensOut: 1, model: "unknown-model" };
      await store.recordUsage(saved.id, turn);
      expect(write).not.toHaveBeenCalled();
      expect(await fs.readFile(file, "utf8")).toBe(original);
      await store.appendMessage(saved.id, message(), "new-thread", turn);
      expect(write).toHaveBeenCalledOnce();
      expect(await store.get(saved.id)).toMatchObject({
        usage: previous,
        cliSessionId: "new-thread",
        messages: [saved.messages[0], message()],
      });
      await store.setCliSessionId(saved.id, "new-thread", turn);
      expect(write).toHaveBeenCalledOnce();
      expect((await new SessionFileStore(root).get(saved.id)).usage).toEqual(previous);
    } finally {
      write.mockRestore();
    }
  },
);

it("does not rewrite unchanged usage or an unchanged CLI ID with zero-token usage", async () => {
  const saved = await store.create(input);
  await store.recordUsage(saved.id, validUsage);
  await store.setCliSessionId(saved.id, "thread");
  const write = vi.spyOn(fs, "writeFile");
  try {
    const turn = { tokensIn: 0, tokensOut: 0, model: validUsage.model, estimatedCost: 0 };
    await store.recordUsage(saved.id, turn);
    await store.setCliSessionId(saved.id, "thread", turn);
    expect(write).not.toHaveBeenCalled();
    expect((await store.get(saved.id)).usage).toEqual(validUsage);
  } finally {
    write.mockRestore();
  }
});

it.each(["tokensIn", "tokensOut"] as const)(
  "ignores unsafe %s at every usage write boundary",
  async (field) => {
    const saved = await store.create(input);
    const turn = { ...validUsage, [field]: 1e300 };
    const write = vi.spyOn(fs, "writeFile");
    try {
      await store.recordUsage(saved.id, turn);
      expect(write).not.toHaveBeenCalled();
      await store.appendMessage(saved.id, message(), "thread", turn);
      await store.setCliSessionId(saved.id, "new-thread", turn);
      expect(write).toHaveBeenCalledTimes(2);
      const session = await store.get(saved.id);
      expect(session).not.toHaveProperty("usage");
      expect(session).toMatchObject({
        cliSessionId: "new-thread",
        messages: [saved.messages[0], message()],
      });
    } finally {
      write.mockRestore();
    }
  },
);
