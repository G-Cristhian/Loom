import type { IpcMain, WebContents } from "electron";
import type { ProjectFileStore } from "./project-files.js";
import { storageHandler } from "./storage-ipc.js";
import { registerContextFileActions, type ContextFilePicker } from "./context-files-ipc.js";

export function registerProjectHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<ProjectFileStore, "list" | "create" | "update" | "setAgents" | "delete" | "addContextFiles" | "removeContextFile">,
  picker: ContextFilePicker,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("projects:list", 0, () => store.list());
  handle("projects:create", 1, (input) => store.create(input));
  handle("projects:update", 2, (id, input) => store.update(id, input));
  handle("projects:setAgents", 2, (id, agentIds) => store.setAgents(id, agentIds));
  handle("projects:delete", 1, (id) => store.delete(id));
  registerContextFileActions(handle, "projects", store, picker);
}
