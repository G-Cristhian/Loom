import type { IpcMain, WebContents } from "electron";
import type { WorkflowFileStore } from "./workflow-files.js";
import { storageHandler } from "./storage-ipc.js";

export function registerWorkflowHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<WorkflowFileStore, "list" | "create" | "update" | "delete">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("workflows:list", 0, () => store.list());
  handle("workflows:create", 1, (input) => store.create(input));
  handle("workflows:update", 2, (id, input) => store.update(id, input));
  handle("workflows:delete", 1, (id) => store.delete(id));
}
