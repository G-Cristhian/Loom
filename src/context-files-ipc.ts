import type { BrowserWindow, dialog, IpcMain, WebContents } from "electron";
import { contextFileStatus } from "./context-file-reader.js";
import { validContextPath } from "./context-files.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";
import { validSlugId } from "./text-validation.js";

export interface ContextFilePicker { window: BrowserWindow; dialog: Pick<typeof dialog, "showOpenDialog"> }

export function registerContextFileActions<T extends { id: string }>(
  handle: ReturnType<typeof storageHandler>, scope: "agents" | "projects",
  store: { list(): Promise<T[]>; addContextFiles(id: unknown, paths: string[]): Promise<T>; removeContextFile(id: unknown, path: unknown): Promise<T> },
  picker: ContextFilePicker,
): void {
  handle(`${scope}:addContextFiles`, 1, async (id) => {
    if (!validSlugId(id)) throw new StorageError("invalid");
    if (!(await store.list()).some((item) => item.id === id)) throw new StorageError("invalid");
    const result = await picker.dialog.showOpenDialog(picker.window, { properties: ["openFile", "multiSelections"] });
    if (result.canceled) {
      const saved = (await store.list()).find((item) => item.id === id);
      if (!saved) throw new StorageError("invalid");
      return saved;
    }
    return store.addContextFiles(id, result.filePaths);
  });
  handle(`${scope}:removeContextFile`, 2, (id, path) => {
    if (!validSlugId(id) || !validContextPath(path)) throw new StorageError("invalid");
    return store.removeContextFile(id, path);
  });
}

export function registerContextFilesHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents): void {
  storageHandler(ipcMain, contents)("contextFiles:status", 1, contextFileStatus);
}
