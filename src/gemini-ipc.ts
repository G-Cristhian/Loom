import type { IpcMain, WebContents, shell } from "electron";
import type { createGeminiKey } from "./gemini-key.js";
import { storageHandler } from "./storage-ipc.js";

export const GEMINI_KEY_URL = "https://aistudio.google.com";

export function registerGeminiHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  key: ReturnType<typeof createGeminiKey>,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("gemini:status", 0, async () => {
    const { keychainAvailable, connected } = await key.status();
    return { keychainAvailable, connected };
  });
  handle("gemini:save", 1, async (value) => { await key.save(value); });
  handle("gemini:remove", 0, async () => { await key.remove(); });
  handle("gemini:openKeyPage", 0, async () => { await external.openExternal(GEMINI_KEY_URL); });
}
