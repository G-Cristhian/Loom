import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "./agent-files.js";
import { storageHandler } from "./storage-ipc.js";
import { registerContextFileActions, type ContextFilePicker } from "./context-files-ipc.js";

export function registerAgentHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<AgentFileStore, "list" | "save" | "delete" | "addContextFiles" | "removeContextFile">,
  picker: ContextFilePicker,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("agents:list", 0, () => store.list());
  handle("agents:save", [1, 2], (agent, apiKey) => store.save(agent, apiKey));
  handle("agents:delete", 1, (id) => store.delete(id));
  registerContextFileActions(handle, "agents", store, picker);
}
