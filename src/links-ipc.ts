import type { IpcMain, WebContents, shell } from "electron";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { openableUrl } from "./openable-url.js";

export function registerLinksHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  external: Pick<typeof shell, "openExternal">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("links:open", 1, async (input) => {
    const url = openableUrl(input);
    if (!url) throw new StorageError("invalid");
    await external.openExternal(url.href);
  });
}
