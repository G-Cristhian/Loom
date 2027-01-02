import { SessionFileStore } from "../src/session-files.js";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeSessionRunner, ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-search-ipc-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
const input = { agentId: "ada", text: "Hello" };
function fixture() {
  const store = new SessionFileStore(root);
  const sessions = {
    trace: vi.fn((id: unknown) => store.trace(id)),
    clear: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    search: vi.fn(async (query: unknown) => store.search(query)),
    setTags: vi.fn((id: unknown, tags: unknown) => store.setTags(id, tags)),
    attachment: vi.fn((id: unknown, file: unknown) => store.attachment(id, file)),
    get: vi.fn(async () => {
      throw new Error("private path");
    }),
  };
  const sessionRunner = fakeSessionRunner();
  return { ...ipcFixture({ sessions, sessionRunner }), sessions, sessionRunner };
}
it("registers session channels and sends events only to the registered window", async () => {
  const f = fixture();
  expect([...f.handlers.keys()]).toEqual([
    "sessions:clear",
    "sessions:list",
    "sessions:search",
    "sessions:get",
    "sessions:trace",
    "sessions:attachment",
    "sessions:updateMemory",
    "sessions:stop",
    "sessions:send",
    "sessions:test",
    "sessions:stopTest",
    "sessions:setTags",
  ]);
  expect(await f.invoke("sessions:test", { draft: true }, "Hi")).toEqual({
    ok: true,
    value: { text: "Test reply", prompt: "Instructions" },
  });
  expect(f.sessionRunner.test).toHaveBeenCalledExactlyOnceWith({ draft: true }, "Hi");
  expect(await f.invoke("sessions:stopTest")).toEqual({ ok: true, value: undefined });
  expect(await f.invoke("sessions:list")).toEqual({ ok: true, value: [] });
  expect(await f.invoke("sessions:search", "  Hello world  ")).toEqual({
    ok: true,
    value: { results: [], more: false },
  });
  expect(f.sessions.search).toHaveBeenCalledExactlyOnceWith("  Hello world  ");
  expect(await f.invoke("sessions:get", "session")).toEqual({ ok: false, code: "storage" });
  expect(await f.invoke("sessions:send", null, input)).toEqual({
    ok: true,
    value: { sessionId: "session" },
  });
  expect(f.sessionRunner.send).toHaveBeenCalledExactlyOnceWith(null, input, expect.any(Function), {
    tools: true,
  });
  expect(f.contents.send).toHaveBeenCalledExactlyOnceWith("sessions:event", {
    sessionId: "session",
    type: "started",
  });
  f.contents.isDestroyed.mockReturnValue(true);
  f.sessionRunner.send.mock.calls[0][2]({ sessionId: "session", type: "error", code: "failed" });
  expect(f.contents.send).toHaveBeenCalledTimes(1);
});
it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects session calls from a %s sender",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "invalid" });
    expect(f.sessions.clear).not.toHaveBeenCalled();
    expect(await f.invoke("sessions:setTags", "session", ["draft"])).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(f.sessions.setTags).not.toHaveBeenCalled();
    expect(await f.invoke("sessions:list")).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("sessions:search", "Hello")).toEqual({ ok: false, code: "invalid" });
    expect(f.sessions.search).not.toHaveBeenCalled();
    expect(await f.invoke("sessions:get", "session")).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("sessions:send", null, input)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke("sessions:test", {}, "Hi")).toEqual({ ok: false, code: "invalid" });
    expect(f.sessionRunner.test).not.toHaveBeenCalled();
    expect(f.sessions.list).not.toHaveBeenCalled();
    expect(f.sessions.get).not.toHaveBeenCalled();
    expect(f.sessionRunner.send).not.toHaveBeenCalled();
  },
);
it.each([
  ["clear", ["extra"]],
  ["list", ["extra"]],
  ["get", []],
  ["get", ["id", "extra"]],
  ["search", []],
  ["search", ["Hello", "extra"]],
  ["setTags", []],
  ["setTags", ["session"]],
  ["setTags", ["session", [], "extra"]],
  ["send", []],
  ["send", [null]],
  ["send", [null, input, "extra"]],
  ["test", [{}]],
  ["test", [{}, "Hi", "extra"]],
  ["stopTest", ["extra"]],
])("rejects the wrong argument count on %s", async (channel, args) => {
  const f = fixture();
  expect(await f.invoke(`sessions:${channel}`, ...(args as unknown[]))).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(f.sessions.list).not.toHaveBeenCalled();
  expect(f.sessions.get).not.toHaveBeenCalled();
  expect(f.sessionRunner.send).not.toHaveBeenCalled();
  expect(f.sessions.search).not.toHaveBeenCalled();
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});

it.each([undefined, null, 42, {}, [], "", "a", "  a  ", "  ", "x".repeat(201)])(
  "rejects invalid search query %# at IPC",
  async (query) => {
    const f = fixture();
    expect(await f.invoke("sessions:search", query)).toEqual({ ok: false, code: "invalid" });
    expect(f.sessions.search).toHaveBeenCalledExactlyOnceWith(query);
  },
);
it.each(["ab", "x".repeat(200), " " + "x".repeat(200), " ".repeat(201) + "ab  "])(
  "accepts a search query at the length boundary %#",
  async (query) => {
    const f = fixture();
    expect(await f.invoke("sessions:search", query)).toEqual({
      ok: true,
      value: { results: [], more: false },
    });
    expect(f.sessions.search).toHaveBeenCalledExactlyOnceWith(query);
  },
);
it("reports a safe search error", async () => {
  const f = fixture();
  f.sessions.search.mockRejectedValueOnce(new Error("private path"));
  expect(await f.invoke("sessions:search", "Hello")).toEqual({ ok: false, code: "storage" });
});

it("refuses clearing while busy and reports removal failures", async () => {
  const f = fixture();
  f.sessionRunner.busy.mockReturnValue(true);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "busy" });
  expect(f.sessions.clear).not.toHaveBeenCalled();
  f.sessionRunner.busy.mockReturnValue(false);
  expect(await f.invoke("sessions:clear")).toEqual({ ok: true, value: undefined });
  expect(f.sessions.clear).toHaveBeenCalledOnce();
  f.sessions.clear.mockRejectedValueOnce(new Error("private failure"));
  expect(await f.invoke("sessions:clear")).toEqual({ ok: false, code: "storage" });
});

it.each(
  [
    undefined,
    null,
    "draft",
    {},
    [null],
    [1],
    [""],
    ["x,y"],
    ["x\ny"],
    ["x".repeat(33)],
    Array(21).fill("draft"),
  ].map((tags) => ({ tags })),
)("rejects invalid tags %# before calling the store", async ({ tags }) => {
  const f = fixture();
  expect(await f.invoke("sessions:setTags", "session", tags)).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});
it.each([null, "../bad", "", 1])("rejects invalid tag session id %#", async (id) => {
  const f = fixture();
  expect(await f.invoke("sessions:setTags", id, ["draft"])).toEqual({ ok: false, code: "invalid" });
  expect(f.sessions.setTags).not.toHaveBeenCalled();
});
it("returns saved normalized tags during a turn and refuses an unknown session", async () => {
  const store = new SessionFileStore(root);
  await store.initialize();
  const saved = await store.create({ ...input, agentName: "Ada", agentBackend: "claude" });
  const f = fixture();
  f.sessionRunner.busy.mockReturnValue(true);
  expect(await f.invoke("sessions:setTags", saved.id, [" Draft ", "draft", "client   x"])).toEqual({
    ok: true,
    value: { ...saved, tags: ["Draft", "client x"] },
  });
  expect(f.sessions.setTags).toHaveBeenLastCalledWith(saved.id, ["Draft", "client x"]);
  expect(await f.invoke("sessions:setTags", saved.id, [])).toEqual({ ok: true, value: saved });
  expect(await f.invoke("sessions:setTags", "unknown", [])).toEqual({ ok: false, code: "invalid" });
});
