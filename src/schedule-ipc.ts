import type { IpcMain, WebContents } from "electron";
import type { ScheduleFileStore } from "./schedule-files.js";
import { storageHandler } from "./storage-ipc.js";

export function registerScheduleHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<ScheduleFileStore, "list" | "create" | "update" | "setEnabled" | "delete" | "listRuns">,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("schedules:list", 0, () => store.list());
  handle("schedules:create", 1, (input) => store.create(input));
  handle("schedules:update", 2, (id, input) => store.update(id, input));
  handle("schedules:setEnabled", 2, (id, enabled) => store.setEnabled(id, enabled));
  handle("schedules:delete", 1, (id) => store.delete(id));
  handle("schedules:listRuns", 1, (id) => store.listRuns(id));
}
