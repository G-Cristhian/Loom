import type { IpcMain, WebContents } from "electron";
import type { SessionFileStore } from "./session-files.js";
import type { createSessionRunner } from "./session-runner.js";
import { storageHandler } from "./storage-ipc.js";

export function registerSessionHandlers(ipcMain: Pick<IpcMain, "handle">, contents: WebContents,
  store: Pick<SessionFileStore, "list" | "get">, runner: Pick<ReturnType<typeof createSessionRunner>, "send">): void {
  const handle = storageHandler(ipcMain, contents);
  handle("sessions:list", 0, () => store.list());
  handle("sessions:get", 1, (id) => store.get(id));
  handle("sessions:send", 2, (id, input) => runner.send(id, input, (event) => {
    if (!contents.isDestroyed()) contents.send("sessions:event", event);
  }));
}
