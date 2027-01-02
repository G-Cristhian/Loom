import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { MAX_AGENT_MEMORY } from "../src/agents/agent-memory.js";
import { StorageError } from "../src/storage-result.js";
import { draft, fakeKeychain, fakeSessionRunner, ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-memory-ipc-"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const sessionRunner = fakeSessionRunner();
  return { ...ipcFixture({ store, sessions, sessionRunner }), sessionRunner };
}

it("wires both memory file operations and returns completed updates without renderer events", async () => {
  const f = await fixture();
  expect(await f.invoke("agents:readMemory", "ada")).toEqual({
    ok: true,
    value: { text: "", overLimit: false },
  });
  expect(await f.invoke("agents:saveMemory", "ada", " New\n")).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await f.invoke("agents:readMemory", "ada")).toEqual({
    ok: true,
    value: { text: " New\n", overLimit: false },
  });
  expect(await f.invoke("sessions:updateMemory", "session")).toEqual({
    ok: true,
    value: { outcome: "nothing" },
  });
  expect(f.sessionRunner.updateMemory).toHaveBeenCalledExactlyOnceWith("session");
  expect(f.contents.send).not.toHaveBeenCalled();
});

it.each([
  ["agents:readMemory", []],
  ["agents:readMemory", ["ada", "extra"]],
  ["agents:saveMemory", []],
  ["agents:saveMemory", ["ada"]],
  ["agents:saveMemory", ["ada", "text", "extra"]],
  ["sessions:updateMemory", []],
  ["sessions:updateMemory", ["session", "extra"]],
] as const)("validates argument count on %s: %#", async (channel, args) => {
  const f = await fixture();
  expect(await f.invoke(channel, ...args)).toEqual({ ok: false, code: "invalid" });
  expect(f.sessionRunner.updateMemory).not.toHaveBeenCalled();
});

it.each([null, 42, "../bad", ""])("validates ids for all new channels: %#", async (id) => {
  const f = await fixture();
  for (const [channel, args] of [
    ["agents:readMemory", [id]],
    ["agents:saveMemory", [id, "text"]],
    ["sessions:updateMemory", [id]],
  ] as const) {
    expect(await f.invoke(channel, ...args)).toEqual({ ok: false, code: "invalid" });
  }
});

it.each([null, {}, 42, "x".repeat(MAX_AGENT_MEMORY + 1)])(
  "validates memory save text: %#",
  async (text) => {
    const f = await fixture();
    expect(await f.invoke("agents:saveMemory", "ada", text)).toEqual({
      ok: false,
      code: "invalid",
    });
  },
);

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "refuses memory operations from %s senders",
  async (kind) => {
    const f = await fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [channel, args] of [
      ["agents:readMemory", ["ada"]],
      ["agents:saveMemory", ["ada", "text"]],
      ["sessions:updateMemory", ["session"]],
    ] as const) {
      expect(await f.invoke(channel, ...args)).toEqual({ ok: false, code: "invalid" });
    }
    expect(f.sessionRunner.updateMemory).not.toHaveBeenCalled();
  },
);

it.each(["unsupported", "notInstalled", "notConnected", "failed", "timeout", "busy"] as const)(
  "preserves the %s hidden turn failure through storageHandler",
  async (code) => {
    const f = await fixture();
    f.sessionRunner.updateMemory.mockRejectedValueOnce(new StorageError(code));
    expect(await f.invoke("sessions:updateMemory", "session")).toEqual({ ok: false, code });
  },
);
