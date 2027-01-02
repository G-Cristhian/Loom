import { expect, it } from "vitest";
import { createGeminiKey, GEMINI_KEY_ACCOUNT, type GeminiKey } from "../src/gemini-key.js";
import { KeychainError } from "../src/keychain.js";
import { StorageError } from "../src/storage-result.js";
import { fakeKeychain } from "./agent-fixtures.js";

const fakeKey = "test-key-123";
function fixture() {
  const keychain = fakeKeychain();
  const key: GeminiKey = createGeminiKey({ keychain });
  return { keychain, key };
}

it("trims and stores a key without requiring a prefix, then deletes the same account", async () => {
  const { key, keychain } = fixture();
  await key.save(` \t${fakeKey}\n `);
  expect(keychain.set).toHaveBeenCalledExactlyOnceWith(GEMINI_KEY_ACCOUNT, fakeKey);
  await key.remove();
  expect(keychain.delete).toHaveBeenCalledExactlyOnceWith(GEMINI_KEY_ACCOUNT);
});

it.each([
  undefined,
  null,
  123,
  true,
  {},
  [],
  "",
  " \t\n ",
  "test key",
  "test\tkey",
  "test\nkey",
  "test\rkey",
  "test\u200bkey",
  "test\ufeffkey",
  "test\u00a0key",
  "test\u2003key",
  "test\u0000key",
  "test\u001fkey",
  "test\u007fkey",
  "test\u0085key",
  "test\u009fkey",
  "test-" + "x".repeat(196),
])("rejects invalid input %# before touching the keychain", async (value) => {
  const { key, keychain } = fixture();
  const failure = await key.save(value).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(StorageError);
  expect(failure).toMatchObject({ code: "invalid", message: "invalid" });
  for (const method of Object.values(keychain)) expect(method).not.toHaveBeenCalled();
});

it("accepts exactly 200 trimmed characters and rejects 201", async () => {
  const { key, keychain } = fixture();
  const value = "test-" + "x".repeat(195);
  await key.save(` ${value} `);
  expect(keychain.set).toHaveBeenCalledExactlyOnceWith(GEMINI_KEY_ACCOUNT, value);
  await expect(key.save(value + "x")).rejects.toMatchObject({ code: "invalid" });
});

it("reports available, disconnected and connected states without returning the key", async () => {
  const { key, keychain } = fixture();
  expect(await key.status()).toEqual({ keychainAvailable: true, connected: false });
  await key.save(fakeKey);
  expect(await key.status()).toEqual({ keychainAvailable: true, connected: true });
  expect(keychain.get).toHaveBeenLastCalledWith(GEMINI_KEY_ACCOUNT);
  await key.remove();
  expect(await key.status()).toEqual({ keychainAvailable: true, connected: false });
});

it("reports unavailable without reading and refuses to save", async () => {
  const { key, keychain } = fixture();
  keychain.available.mockResolvedValue(false);
  expect(await key.status()).toEqual({ keychainAvailable: false, connected: false });
  expect(keychain.get).not.toHaveBeenCalled();
  await expect(key.save(fakeKey)).rejects.toMatchObject({ code: "storage", message: "storage" });
  expect(keychain.set).not.toHaveBeenCalled();
});

it.each([new KeychainError(), new Error(`tool output: ${fakeKey}`)])(
  "sanitizes keychain errors",
  async (failure) => {
    const { key, keychain } = fixture();
    keychain.set.mockRejectedValue(failure);
    keychain.delete.mockRejectedValue(failure);
    keychain.get.mockRejectedValue(failure);
    for (const operation of [
      () => key.key(),
      () => key.status(),
      () => key.save(fakeKey),
      () => key.remove(),
    ]) {
      const error = await operation().catch((error: unknown) => error);
      expect(error).toBeInstanceOf(StorageError);
      expect(error).toMatchObject({ code: "storage", message: "storage" });
      expect(String(error)).not.toContain(fakeKey);
      expect(String(error)).not.toContain("tool output");
      expect(error).not.toHaveProperty("cause");
    }
  },
);

it("sanitizes availability failures", async () => {
  const { key, keychain } = fixture();
  keychain.available.mockRejectedValue(new Error(fakeKey));
  expect(await key.status()).toEqual({ keychainAvailable: false, connected: false });
  await expect(key.save(fakeKey)).rejects.toMatchObject({ code: "storage", message: "storage" });
  expect(keychain.set).not.toHaveBeenCalled();
});
