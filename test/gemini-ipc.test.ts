import { expect, it } from "vitest";
import { createGeminiKey } from "../src/gemini-key.js";
import { GEMINI_KEY_URL, GEMINI_INSTALL_URL } from "../src/gemini-bridge.js";
import { fakeKeychain, ipcFixture } from "./agent-fixtures.js";

const fakeKey = "test-key-123";
const calls = [
  ["status", []],
  ["save", [fakeKey]],
  ["remove", []],
  ["openKeyPage", []],
  ["openInstallGuide", []],
] as const;
function fixture() {
  const keychain = fakeKeychain();
  const f = ipcFixture({ gemini: createGeminiKey({ keychain }) });
  return { ...f, keychain };
}

it("registers only the five Gemini channels and returns no secrets", async () => {
  const f = fixture();
  expect([...f.handlers.keys()]).toEqual(calls.map(([name]) => `gemini:${name}`));
  expect(await f.invoke("gemini:save", fakeKey)).toEqual({ ok: true, value: undefined });
  expect(f.keychain.set).toHaveBeenCalledExactlyOnceWith("gemini:api-key", fakeKey);
  expect(await f.invoke("gemini:status")).toEqual({
    ok: true,
    value: { keychainAvailable: true, connected: true },
  });
  expect(await f.invoke("gemini:remove")).toEqual({ ok: true, value: undefined });
  expect(await f.invoke("gemini:openKeyPage")).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(GEMINI_KEY_URL);
  expect(await f.invoke("gemini:openInstallGuide")).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenLastCalledWith(GEMINI_INSTALL_URL);
  expect(GEMINI_INSTALL_URL).toBe("https://github.com/google-gemini/gemini-cli");
});

it.each(calls)("rejects wrong argument counts for gemini:%s", async (name, args) => {
  const f = fixture();
  expect(await f.invoke(`gemini:${name}`, ...args, "extra")).toEqual({
    ok: false,
    code: "invalid",
  });
  if (name === "save")
    expect(await f.invoke("gemini:save")).toEqual({ ok: false, code: "invalid" });
  for (const method of [...Object.values(f.keychain), f.external.openExternal])
    expect(method).not.toHaveBeenCalled();
});

it.each(["unknown", "subframe", "missing", "destroyed"])(
  "rejects %s senders before side effects",
  async (kind) => {
    const f = fixture();
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    for (const [name, args] of calls)
      expect(await f.invoke(`gemini:${name}`, ...args)).toEqual({ ok: false, code: "invalid" });
    for (const method of [...Object.values(f.keychain), f.external.openExternal])
      expect(method).not.toHaveBeenCalled();
  },
);

it("sanitizes every failure and rejects invalid keys", async () => {
  const f = fixture();
  for (const method of [f.keychain.get, f.keychain.set, f.keychain.delete, f.external.openExternal])
    method.mockRejectedValue(new Error(fakeKey));
  expect(await f.invoke("gemini:status")).toEqual({ ok: false, code: "storage" });
  expect(await f.invoke("gemini:save", "test key")).toEqual({ ok: false, code: "invalid" });
  for (const [name, args] of calls.slice(1))
    expect(await f.invoke(`gemini:${name}`, ...args)).toEqual({ ok: false, code: "storage" });
});
