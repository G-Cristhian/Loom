import { expect, it, vi } from "vitest";
import { CODEX_INSTALL_URL } from "../src/codex-ipc.js";
import { StorageError } from "../src/storage-result.js";
import { ipcFixture } from "./agent-fixtures.js";
import { privateOutput } from "./cli-fixtures.js";

const calls = [
  ["models", []],
  ["status", []],
  ["login", []],
  ["cancelLogin", []],
  ["logout", []],
  ["openInstallGuide", []],
] as const;

function fixture() {
  const cli = {
    models: vi.fn(async () => ({ models: [{ id: "test", label: "Test" }], defaultModel: "test" })),
    status: vi.fn(async () => ({ installed: true, signedIn: true })),
    login: vi.fn(async () => {}),
    cancelLogin: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
  };
  return { ...ipcFixture({ codex: cli }), cli };
}

it("registers all Codex channels with fixed install instructions and no secret return value", async () => {
  const f = fixture();
  for (const [channel, args] of calls) {
    const result = await f.invoke(`codex:${channel}`, ...args);
    expect(result).toEqual({
      ok: true,
      value:
        channel === "models"
          ? { models: [{ id: "test", label: "Test" }], defaultModel: "test" }
          : channel === "status"
            ? { installed: true, signedIn: true }
            : undefined,
    });
  }
  for (const action of [f.cli.models, f.cli.status, f.cli.login, f.cli.cancelLogin, f.cli.logout])
    expect(action).toHaveBeenCalledExactlyOnceWith();
  expect(CODEX_INSTALL_URL).toBe("https://github.com/openai/codex");
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(CODEX_INSTALL_URL);
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects every Codex call from %s senders before side effects",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [channel, args] of calls)
      expect(await f.invoke(`codex:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
    for (const method of [...Object.values(f.cli), f.external.openExternal])
      expect(method).not.toHaveBeenCalled();
  },
);

it.each(calls)("rejects wrong argument counts for codex:%s", async (channel, args) => {
  const f = fixture();
  expect(await f.invoke(`codex:${channel}`, ...args, "extra")).toEqual({
    ok: false,
    code: "invalid",
  });
  for (const method of [...Object.values(f.cli), f.external.openExternal])
    expect(method).not.toHaveBeenCalled();
});

it.each(["invalid", "storage", "unexpected"])("returns a safe %s error code", async (code) => {
  const f = fixture();
  f.cli.logout.mockRejectedValue(
    code === "unexpected"
      ? new Error(privateOutput)
      : new StorageError(code as "invalid" | "storage"),
  );
  expect(await f.invoke("codex:logout")).toEqual({
    ok: false,
    code: code === "unexpected" ? "storage" : code,
  });
});

it("sanitizes failures opening the fixed install URL", async () => {
  const f = fixture();
  f.external.openExternal.mockRejectedValue(new Error("private details"));
  expect(await f.invoke("codex:openInstallGuide")).toEqual({ ok: false, code: "storage" });
});
