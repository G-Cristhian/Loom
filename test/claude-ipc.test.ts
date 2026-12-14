import { expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { registerClaudeHandlers } from "../src/claude-ipc.js";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture, savedAgent } from "./agent-fixtures.js";
import { fakeToken } from "./claude-fixtures.js";

const calls = [
  ["status", []], ["login", []], ["cancelLogin", []], ["saveToken", [fakeToken]], ["removeToken", []], ["openInstallGuide", []],
] as const;

function fixture() {
  const f = ipcFixture({ list: vi.fn(), save: vi.fn(async () => savedAgent()), delete: vi.fn() });
  const cli = {
    status: vi.fn(async () => ({ installed: true, signedIn: true, tokenSaved: false })),
    login: vi.fn(async () => {}), cancelLogin: vi.fn(async () => {}),
    saveToken: vi.fn(async (_token: unknown) => {}), removeToken: vi.fn(async () => {}),
  };
  const external = { openExternal: vi.fn(async (_url: string) => {}) };
  registerClaudeHandlers(f.ipcMain, f.contents as unknown as WebContents, cli, external);
  return { ...f, cli, external };
}

it("registers all Claude channels with fixed install instructions and no secret return value", async () => {
  const f = fixture();
  for (const [channel, args] of calls) {
    const result = await f.invoke(`claude:${channel}`, ...args);
    expect(result).toEqual({ ok: true, value: channel === "status" ? { installed: true, signedIn: true, tokenSaved: false } : undefined });
  }
  expect(f.cli.saveToken).toHaveBeenCalledExactlyOnceWith(fakeToken);
  for (const action of [f.cli.status, f.cli.login, f.cli.cancelLogin, f.cli.removeToken]) expect(action).toHaveBeenCalledExactlyOnceWith();
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith("https://docs.claude.com/en/docs/claude-code/setup");
});

it.each(["unknown", "subframe", "missing", "destroyed"])("rejects every Claude call from %s senders before side effects", async (kind) => {
  const f = fixture();
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  for (const [channel, args] of calls) expect(await f.invoke(`claude:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
  for (const method of [...Object.values(f.cli), f.external.openExternal]) expect(method).not.toHaveBeenCalled();
});

it.each(calls)("rejects wrong argument counts for claude:%s", async (channel, args) => {
  const f = fixture();
  expect(await f.invoke(`claude:${channel}`, ...args, "extra")).toEqual({ ok: false, code: "invalid" });
  if (channel === "saveToken") expect(await f.invoke(`claude:${channel}`)).toEqual({ ok: false, code: "invalid" });
  for (const method of [...Object.values(f.cli), f.external.openExternal]) expect(method).not.toHaveBeenCalled();
});

it.each(["invalid", "storage", "unexpected"])("returns a safe %s error code", async (code) => {
  const f = fixture();
  f.cli.saveToken.mockRejectedValue(code === "unexpected" ? new Error(fakeToken) : new StorageError(code as "invalid" | "storage"));
  expect(await f.invoke("claude:saveToken", fakeToken)).toEqual({ ok: false, code: code === "unexpected" ? "storage" : code });
});

it("sanitizes failures opening the fixed install URL", async () => {
  const f = fixture();
  f.external.openExternal.mockRejectedValue(new Error("private details"));
  expect(await f.invoke("claude:openInstallGuide")).toEqual({ ok: false, code: "storage" });
});
