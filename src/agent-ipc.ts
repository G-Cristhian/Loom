import { StorageError } from "./storage-result.js";
import type { KnowledgeJobs } from "./knowledge-jobs.js";
import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "./agent-files.js";
import { storageHandler } from "./storage-ipc.js";
import { registerContextFileActions } from "./context-files-ipc.js";
import { registerKnowledgeBaseActions } from "./knowledge-base-ipc.js";
import type { FilePicker } from "./file-picker.js";

export function registerAgentHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<
    AgentFileStore,
    | "list"
    | "get"
    | "save"
    | "delete"
    | "updateContextFiles"
    | "setKnowledgeBase"
    | "readKnowledgeIndex"
    | "readMemory"
    | "saveMemory"
    | "versions"
    | "version"
    | "restore"
  > &
    Partial<Pick<AgentFileStore, "saveFromBrowser">>,
  picker: FilePicker,
  knowledge?: Pick<KnowledgeJobs, "status" | "check">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("agents:versions", 1, (id) => store.versions(id));
  handle("agents:version", 2, (id, file) => store.version(id, file));
  handle("agents:restore", 2, (id, file) => store.restore(id, file));
  handle("agents:list", 0, () => store.list());
  handle(
    "agents:save",
    [1, 2],
    (agent, apiKey) => store.save(agent, apiKey),
    (agent, apiKey) =>
      store.saveFromBrowser
        ? store.saveFromBrowser(agent, apiKey)
        : Promise.reject(new StorageError("desktopOnly")),
  );
  handle("agents:delete", 1, (id) => store.delete(id));
  handle("agents:readMemory", 1, (id) => store.readMemory(id));
  handle("agents:saveMemory", 2, (id, text) => store.saveMemory(id, text));
  registerContextFileActions(handle, "agents", store, picker);
  registerKnowledgeBaseActions(handle, store, picker, knowledge);
}
