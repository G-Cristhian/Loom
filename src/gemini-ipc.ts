import type { IpcMain, WebContents, shell } from "electron";
import type { GeminiKey } from "./gemini-key.js";
import { GEMINI_KEY_URL, GEMINI_INSTALL_URL } from "./gemini-bridge.js";
import { storageHandler } from "./storage-ipc.js";

export function registerGeminiHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  key: GeminiKey,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("gemini:status", 0, () => key.status());
  handle("gemini:save", 1, (value) => key.save(value));
  handle("gemini:remove", 0, () => key.remove());
  handle("gemini:openKeyPage", 0, () => external.openExternal(GEMINI_KEY_URL));
  handle("gemini:openInstallGuide", 0, () => external.openExternal(GEMINI_INSTALL_URL));
}
