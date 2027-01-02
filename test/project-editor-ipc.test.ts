import type { WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { registerEditorHandlers } from "../src/project-editor-ipc.js";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture } from "./agent-fixtures.js";

function fixture() {
  const f = ipcFixture();
  const store = {
    list: vi.fn(async () => ({ kind: "unavailable" as const })),
    read: vi.fn(async () => ({ kind: "binary" as const })),
    write: vi.fn(async () => ({ ok: true as const, version: "new" })),
  };
  registerEditorHandlers(f.ipcMain, f.contents as unknown as WebContents, store);
  return { ...f, store };
}
it("wires editor calls with only project IDs and relative paths", async () => {
  const f = fixture();
  expect(await f.invoke("editor:list", "app", "")).toEqual({
    ok: true,
    value: { kind: "unavailable" },
  });
  expect(f.store.list).toHaveBeenCalledExactlyOnceWith("app", "");
  expect(await f.invoke("editor:read", "app", "src/file")).toEqual({
    ok: true,
    value: { kind: "binary" },
  });
  expect(f.store.read).toHaveBeenCalledExactlyOnceWith("app", "src/file");
  expect(await f.invoke("editor:write", "app", "src/file", "edit", "base")).toMatchObject({
    ok: true,
    value: { ok: true },
  });
  expect(f.store.write).toHaveBeenLastCalledWith("app", "src/file", "edit", "base", undefined);
  await f.invoke("editor:write", "app", "src/file", "edit", "base", true);
  expect(f.store.write).toHaveBeenLastCalledWith("app", "src/file", "edit", "base", true);
});
it.each(["unknown", "subframe", "missing", "destroyed"])("rejects a %s sender", async (kind) => {
  const f = fixture();
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  for (const [channel, args] of [
    ["list", ["app", ""]],
    ["read", ["app", "file"]],
    ["write", ["app", "file", "edit", "base"]],
  ] as const) {
    expect(await f.invoke(`editor:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
    expect(f.store[channel]).not.toHaveBeenCalled();
  }
});
it("checks every argument count before invoking the store", async () => {
  const f = fixture();
  for (const channel of ["list", "read", "write"] as const) {
    for (let count = 0; count <= 6; count++) {
      if (channel === "write" ? count === 4 || count === 5 : count === 2) continue;
      expect(await f.invoke(`editor:${channel}`, ...Array(count).fill("fixture"))).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    expect(f.store[channel]).not.toHaveBeenCalled();
  }
});
it.each(["invalid", "storage", "unexpected"])(
  "sanitizes %s failures without exposing file details",
  async (code) => {
    const f = fixture();
    const error =
      code === "unexpected"
        ? new Error("Private text and path")
        : new StorageError(code as "invalid" | "storage");
    f.store.list.mockRejectedValue(error);
    f.store.read.mockRejectedValue(error);
    f.store.write.mockRejectedValue(error);
    for (const [channel, args] of [
      ["list", ["app", ""]],
      ["read", ["app", "file"]],
      ["write", ["app", "file", "edit", "base"]],
    ] as const) {
      expect(await f.invoke(`editor:${channel}`, ...args)).toEqual({
        ok: false,
        code: code === "unexpected" ? "storage" : code,
      });
    }
  },
);
