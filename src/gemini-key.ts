import type { GeminiStatus } from "./bridge.js";
import type { Keychain } from "./keychain.js";
import { StorageError } from "./storage-result.js";
import { hasControlCharacters } from "./text-validation.js";

export const GEMINI_KEY_ACCOUNT = "gemini:api-key";

export function createGeminiKey({ keychain }: { keychain: Keychain }) {
  return {
    async status(): Promise<GeminiStatus> {
      let keychainAvailable = false;
      try {
        keychainAvailable = await keychain.available();
        return { keychainAvailable, connected: keychainAvailable && !!await keychain.get(GEMINI_KEY_ACCOUNT) };
      } catch {
        return { keychainAvailable, connected: false };
      }
    },
    async save(value: unknown): Promise<void> {
      if (typeof value !== "string") throw new StorageError("invalid");
      const key = value.trim();
      if (!key || key.length > 200 || /\s/u.test(key) || hasControlCharacters(key)) throw new StorageError("invalid");
      try {
        if (!await keychain.available()) throw new StorageError("storage");
        await keychain.set(GEMINI_KEY_ACCOUNT, key);
      } catch { throw new StorageError("storage"); }
    },
    async remove(): Promise<void> {
      try { await keychain.delete(GEMINI_KEY_ACCOUNT); }
      catch { throw new StorageError("storage"); }
    },
  };
}
