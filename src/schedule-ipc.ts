import type { IpcMain, WebContents } from "electron";
import type { createScheduler } from "./scheduler.js";
import { scheduleId } from "./schedules/schedule-validation.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import { storageHandler } from "./storage-ipc.js";
import { normalizeCreatedAt } from "./text-validation.js";
import { scheduleView } from "./schedules/schedule.js";

export function registerScheduleHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<ScheduleFileStore, "list" | "create" | "update" | "setEnabled" | "delete" | "listRuns" | "keychainAvailable">,
  scheduler: Pick<ReturnType<typeof createScheduler>, "runNow" | "skipNext" | "status">,
  notificationsSupported: () => boolean = () => false,
): void {
  const handle = storageHandler(ipcMain, contents);
  handle("schedules:notificationsSupported", 0, async () => notificationsSupported());
  handle("schedules:keychainAvailable", 0, () => store.keychainAvailable());
  handle("schedules:list", 0, async () => (await store.list()).map(scheduleView));
  handle("schedules:create", 1, async (input) => scheduleView(await store.create(input)));
  handle("schedules:update", 2, async (id, input) => scheduleView(await store.update(id, input)));
  handle("schedules:setEnabled", 2, async (id, enabled) => scheduleView(await store.setEnabled(id, enabled)));
  handle("schedules:delete", 1, (id) => store.delete(id));
  handle("schedules:listRuns", 1, (id) => store.listRuns(id));
  handle("schedules:runNow", 1, (id) => scheduler.runNow(scheduleId(id)));
  handle("schedules:skipNext", 2, (id, expectedSlot) => scheduler.skipNext(scheduleId(id), normalizeCreatedAt(expectedSlot)));
  handle("schedules:status", 1, (id) => scheduler.status(scheduleId(id)));
}
