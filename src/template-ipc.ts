import type { IpcMain, WebContents } from "electron";
import type { TemplateFileStore } from "./template-files.js";
import { storageHandler } from "./storage-ipc.js";

export function registerTemplateHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<TemplateFileStore, "list" | "save" | "delete">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("templates:list", 0, () => store.list());
  handle("templates:save", [1, 2], (input, id) => store.save(input, id));
  handle("templates:delete", 1, (id) => store.delete(id));
}
