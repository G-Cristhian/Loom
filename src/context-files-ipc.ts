import type { IpcMain, WebContents } from "electron";
import { addRegularContextFiles, contextFileStatus } from "./context-file-reader.js";
import { validContextPath } from "./context-files.js";
import type { FilePicker } from "./file-picker.js";
import { storageHandler } from "./storage-ipc.js";
import { StorageError } from "./storage-result.js";

interface ContextFileStore<T = { contextFiles: string[] }> {
  updateContextFiles(id: unknown, change: (paths: string[]) => Promise<string[]>): Promise<T>;
}

export function registerContextFileActions<T>(
  handle: ReturnType<typeof storageHandler>,
  scope: "agents" | "projects",
  store: ContextFileStore<T>,
  picker: FilePicker,
): void {
  handle(`${scope}:addContextFiles`, 1, async (id) => {
    const saved = await store.updateContextFiles(id, async (paths) => paths);
    const result = await picker.dialog.showOpenDialog(picker.window, {
      properties: ["openFile", "multiSelections"],
    });
    if (result.canceled) return saved;
    return store.updateContextFiles(id, (paths) => addRegularContextFiles(paths, result.filePaths));
  });
  handle(`${scope}:removeContextFile`, 2, (id, path) => {
    if (!validContextPath(path)) throw new StorageError("invalid");
    return store.updateContextFiles(id, async (paths) => paths.filter((item) => item !== path));
  });
}

export function registerContextFilesHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  stores: { agent?: ContextFileStore; project?: ContextFileStore },
): void {
  storageHandler(ipcMain, contents)("contextFiles:status", 2, async (scope, id) => {
    if (scope !== "agent" && scope !== "project") throw new StorageError("invalid");
    const store = stores[scope];
    if (!store) throw new StorageError("invalid");
    const saved = await store.updateContextFiles(id, async (paths) => paths);
    return contextFileStatus(saved.contextFiles);
  });
}
