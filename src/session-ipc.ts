import type { IpcMain, WebContents } from "electron";
import type { SessionFileStore } from "./session-files.js";
import type { createSessionRunner } from "./session-runner.js";
import { StorageError } from "./storage-result.js";
import { storageHandler } from "./storage-ipc.js";
import { sessionSearchQuery } from "./sessions/session-search.js";

export function registerSessionHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents,
  store: Pick<SessionFileStore, "list" | "search" | "get" | "clear">, runner: Pick<ReturnType<typeof createSessionRunner>, "send" | "busy">): void {
  const handle = storageHandler(ipcMain, contents);
  handle("sessions:clear", 0, async () => {
    if (runner.busy()) throw new StorageError("busy");
    await store.clear();
  });
  handle("sessions:list", 0, () => store.list());
  handle("sessions:search", 1, (query) => store.search(sessionSearchQuery(query)));
  handle("sessions:get", 1, (id) => store.get(id));
  handle("sessions:send", 2, (id, input) => runner.send(id, input, (event) => {
    if (!contents.isDestroyed()) contents.send("sessions:event", event);
  }));
}
