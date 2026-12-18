import type { IpcMain, WebContents, shell } from "electron";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";

export function registerLinksHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("links:open", 1, async (input) => {
    if (typeof input !== "string" || input.length > 2048) throw new StorageError("invalid");
    let url: URL;
    try { url = new URL(input); }
    catch { throw new StorageError("invalid"); }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) throw new StorageError("invalid");
    await external.openExternal(url.href);
  });
}
