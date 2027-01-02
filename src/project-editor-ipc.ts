import type { IpcMain, WebContents } from "electron";
import type { ProjectEditorStore } from "./project-editor.js";
import { storageHandler } from "./storage-ipc.js";

export function registerEditorHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<ProjectEditorStore, "list" | "read" | "write">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("editor:list", 2, (id, dir) => store.list(id, dir));
  handle("editor:read", 2, (id, path) => store.read(id, path));
  handle("editor:write", [4, 5], (id, path, content, version, force) =>
    store.write(id, path, content, version, force),
  );
}
