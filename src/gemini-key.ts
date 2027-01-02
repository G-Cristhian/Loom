import type { GeminiStatus } from "./gemini-bridge.js";
import type { Keychain } from "./keychain.js";
import { StorageError } from "./storage-result.js";
import { hasControlCharacters } from "./text-validation.js";

export const GEMINI_KEY_ACCOUNT = "gemini:api-key";
export type GeminiKey = ReturnType<typeof createGeminiKey>;

export function createGeminiKey({ keychain }: { keychain: Keychain }) {
  return {
    async key(): Promise<string | undefined> {
      try {
        return (await keychain.available()) ? await keychain.get(GEMINI_KEY_ACCOUNT) : undefined;
      } catch {
        throw new StorageError("storage");
      }
    },
    async status(): Promise<GeminiStatus> {
      let keychainAvailable = false;
      try {
        keychainAvailable = await keychain.available();
      } catch {
        return { keychainAvailable: false, connected: false };
      }
      if (!keychainAvailable) return { keychainAvailable: false, connected: false };
      try {
        return { keychainAvailable: true, connected: !!(await keychain.get(GEMINI_KEY_ACCOUNT)) };
      } catch {
        throw new StorageError("storage");
      }
    },
    async save(value: unknown): Promise<void> {
      if (typeof value !== "string") throw new StorageError("invalid");
      const key = value.trim();
      if (
        !key ||
        key.length > 200 ||
        /\s/u.test(key) ||
        /\p{Cf}/u.test(key) ||
        hasControlCharacters(key)
      )
        throw new StorageError("invalid");
      try {
        if (!(await keychain.available())) throw new StorageError("storage");
        await keychain.set(GEMINI_KEY_ACCOUNT, key);
      } catch {
        throw new StorageError("storage");
      }
    },
    async remove(): Promise<void> {
      try {
        await keychain.delete(GEMINI_KEY_ACCOUNT);
      } catch {
        throw new StorageError("storage");
      }
    },
  };
}
