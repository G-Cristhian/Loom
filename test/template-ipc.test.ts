import { expect, it, vi } from "vitest";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture } from "./agent-fixtures.js";

const input = { name: "Research", text: "Research this" };
function fixture() {
  const saved = { ...input, id: "research.md", updatedAt: "2026-01-01T00:00:00.000Z" };
  const store = {
    list: vi.fn(async () => [saved]),
    save: vi.fn(async () => saved),
    delete: vi.fn(async () => {}),
  };
  return { ...ipcFixture({ templates: store }), store, saved };
}

it("passes each template channel from the trusted frame, with optional save id", async () => {
  const f = fixture();
  expect(await f.invoke("templates:list")).toEqual({ ok: true, value: [f.saved] });
  expect(await f.invoke("templates:save", input)).toEqual({ ok: true, value: f.saved });
  expect(f.store.save).toHaveBeenLastCalledWith(input, undefined);
  expect(await f.invoke("templates:save", input, f.saved.id)).toEqual({ ok: true, value: f.saved });
  expect(f.store.save).toHaveBeenLastCalledWith(input, f.saved.id);
  expect(await f.invoke("templates:delete", f.saved.id)).toEqual({ ok: true, value: undefined });
  expect(f.store.delete).toHaveBeenCalledExactlyOnceWith(f.saved.id);
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects template calls from a %s sender",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [channel, args] of [
      ["list", []],
      ["save", [input]],
      ["delete", ["research.md"]],
    ] as const) {
      expect(await f.invoke(`templates:${channel}`, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
      expect(f.store[channel]).not.toHaveBeenCalled();
    }
  },
);

it("rejects wrong argument counts before accessing the store", async () => {
  const f = fixture();
  for (const [channel, args] of [
    ["list", [1]],
    ["save", []],
    ["save", [input, "research.md", "extra"]],
    ["delete", []],
    ["delete", ["research.md", "extra"]],
  ] as const) {
    expect(await f.invoke(`templates:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
    expect(f.store[channel]).not.toHaveBeenCalled();
  }
});

it.each(["invalid", "storage", "unexpected"])(
  "returns safe errors for %s failures",
  async (code) => {
    const f = fixture();
    const error =
      code === "unexpected"
        ? new Error("private path")
        : new StorageError(code as "invalid" | "storage");
    for (const fn of Object.values(f.store)) fn.mockRejectedValue(error);
    for (const [channel, args] of [
      ["list", []],
      ["save", [input]],
      ["delete", ["research.md"]],
    ] as const) {
      expect(await f.invoke(`templates:${channel}`, ...args)).toEqual({
        ok: false,
        code: code === "unexpected" ? "storage" : code,
      });
    }
  },
);
