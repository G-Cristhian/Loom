import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "./agent-files.js";
import { storageHandler } from "./storage-ipc.js";
import { registerContextFileActions } from "./context-files-ipc.js";
import type { FilePicker } from "./file-picker.js";

export function registerAgentHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<AgentFileStore, "list" | "save" | "delete" | "updateContextFiles" | "readMemory" | "saveMemory">,
  picker: FilePicker,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("agents:list", 0, () => store.list());
  handle("agents:save", [1, 2], (agent, apiKey) => store.save(agent, apiKey));
  handle("agents:delete", 1, (id) => store.delete(id));
  handle("agents:readMemory", 1, (id) => store.readMemory(id));
  handle("agents:saveMemory", 2, (id, text) => store.saveMemory(id, text));
  registerContextFileActions(handle, "agents", store, picker);
}
