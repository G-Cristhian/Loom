import type { IpcMain, WebContents } from "electron";
import type { FilePicker } from "./file-picker.js";
import { watchFolder } from "./schedules/watch-pattern.js";
import { S } from "./strings.js";
import type { createScheduler } from "./scheduler.js";
import { scheduleId } from "./schedules/schedule-validation.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import { storageHandler } from "./storage-ipc.js";
import { normalizeCreatedAt } from "./text-validation.js";
import { scheduleView } from "./schedules/schedule.js";

export function registerScheduleHandlers(
  ipcMain: Pick<IpcMain, "handle">,
  contents: WebContents,
  store: Pick<
    ScheduleFileStore,
    "list" | "create" | "update" | "setEnabled" | "delete" | "listRuns" | "keychainAvailable"
  >,
  scheduler: Pick<ReturnType<typeof createScheduler>, "runNow" | "skipNext" | "status"> &
    Partial<Pick<ReturnType<typeof createScheduler>, "scheduleChanged">>,
  notificationsSupported: () => boolean = () => false,
  picker?: FilePicker,
): void {
  const handle = storageHandler(ipcMain, contents);
  async function syncSavedSchedule(id: string) {
    try {
      await scheduler.scheduleChanged?.(id);
    } catch (error) {
      console.error("Could not sync saved schedule", error);
    }
  }
  handle("schedules:chooseFolder", 0, async () => {
    if (!picker) return undefined;
    const result = await picker.dialog.showOpenDialog(picker.window, {
      title: S.schedules.watch.choose,
      properties: ["openDirectory"],
    });
    return result.canceled || !result.filePaths.length
      ? undefined
      : watchFolder(result.filePaths[0]);
  });
  handle("schedules:notificationsSupported", 0, async () => notificationsSupported());
  handle("schedules:keychainAvailable", 0, () => store.keychainAvailable());
  handle("schedules:list", 0, async () => (await store.list()).map(scheduleView));
  handle(
    "schedules:create",
    1,
    async (input) => {
      const saved = await store.create(input);
      await syncSavedSchedule(saved.id);
      return scheduleView(saved);
    },
    async (input) => {
      const saved = await store.create(input, true);
      await syncSavedSchedule(saved.id);
      return scheduleView(saved);
    },
  );
  handle(
    "schedules:update",
    2,
    async (id, input) => {
      const saved = await store.update(id, input);
      await syncSavedSchedule(saved.id);
      return scheduleView(saved);
    },
    async (id, input) => {
      const saved = await store.update(id, input, true);
      await syncSavedSchedule(saved.id);
      return scheduleView(saved);
    },
  );
  handle("schedules:setEnabled", 2, async (id, enabled) => {
    const saved = await store.setEnabled(id, enabled);
    await syncSavedSchedule(saved.id);
    return scheduleView(saved);
  });
  handle("schedules:delete", 1, async (id) => {
    await store.delete(id);
    await syncSavedSchedule(scheduleId(id));
  });
  handle("schedules:listRuns", 1, (id) => store.listRuns(id));
  handle("schedules:runNow", 1, (id) => scheduler.runNow(scheduleId(id)));
  handle("schedules:skipNext", 2, (id, expectedSlot) =>
    scheduler.skipNext(scheduleId(id), normalizeCreatedAt(expectedSlot)),
  );
  handle("schedules:status", 1, (id) => scheduler.status(scheduleId(id)));
}
