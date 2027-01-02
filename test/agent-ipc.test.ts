import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { expect, it, vi } from "vitest";
import { StorageError } from "../src/storage-result.js";
import { agentInput, draft, ipcFixture, savedAgent } from "./agent-fixtures.js";

function fixture() {
  const agent = savedAgent();
  const store = {
    versions: vi.fn(async () => ({ versions: [], skipped: 0 })),
    version: vi.fn(),
    restore: vi.fn(async () => agent),
    list: vi.fn(async () => [agent]),
    save: vi.fn(async () => agent),
    delete: vi.fn(async () => {}),
    updateContextFiles: vi.fn(async () => agent),
    get: vi.fn(async () => agent),
    readKnowledgeIndex: vi.fn(async () => undefined),
    setKnowledgeBase: vi.fn(async () => agent),
    readMemory: vi.fn(async () => ({ text: "Notes", overLimit: false })),
    saveMemory: vi.fn(async () => {}),
  };
  return { ...ipcFixture({ store }), agent, store };
}

it("passes saves, updates, deletes and list calls from the app's own main frame", async () => {
  const f = fixture();
  expect(await f.invoke("agents:list")).toEqual({ ok: true, value: [f.agent] });
  expect(await f.invoke("agents:save", draft(), "secret")).toEqual({ ok: true, value: f.agent });
  expect(f.store.save).toHaveBeenCalledWith(draft(), "secret");
  expect(await f.invoke("agents:save", agentInput(f.agent))).toEqual({ ok: true, value: f.agent });
  expect(await f.invoke("agents:delete", "ada")).toEqual({ ok: true, value: undefined });
  expect(f.store.delete).toHaveBeenCalledWith("ada");
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "refuses %s senders before touching storage",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [channel, args] of [
      ["list", []],
      ["save", [draft(), "secret"]],
      ["delete", ["ada"]],
    ] as const) {
      expect(await f.invoke(`agents:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
    }
    for (const method of Object.values(f.store)) expect(method).not.toHaveBeenCalled();
  },
);

it("trusts the app's main frame even when Chromium encodes its file URL differently", async () => {
  const f = fixture();
  f.frame.url = "file:///test-app/ui/%69ndex.html" + NEW_AGENT_ROUTE;
  expect(await f.invoke("agents:list")).toEqual({ ok: true, value: [f.agent] });
  expect(f.store.list).toHaveBeenCalledOnce();
});

it("rejects missing or extra arguments before calling storage", async () => {
  const f = fixture();
  for (const [channel, args] of [
    ["save", []],
    ["save", [draft(), undefined, "extra"]],
    ["list", ["extra"]],
    ["delete", []],
    ["delete", ["ada", "extra"]],
  ] as const) {
    expect(await f.invoke(`agents:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
  }
  for (const method of Object.values(f.store)) expect(method).not.toHaveBeenCalled();
});

it.each(["storage", "keychain", "invalid", "unexpected"])(
  "returns only the safe %s error code",
  async (code) => {
    const f = fixture();
    const error =
      code === "unexpected"
        ? new Error("/private/path secret tool output")
        : new StorageError(code as "storage" | "keychain" | "invalid");
    f.store.save.mockRejectedValue(error);
    const result = await f.invoke("agents:save", draft(), "secret");
    expect(result).toEqual({ ok: false, code: code === "unexpected" ? "storage" : code });
    expect(JSON.stringify(result)).not.toMatch(/path|secret|stack|message/);
  },
);
