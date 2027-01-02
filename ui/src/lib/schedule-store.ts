import type {
  RunNowResult,
  ScheduleView,
  ScheduleSaveInput,
  ScheduleRun,
  ScheduleStatus,
  SkipNextResult,
} from "../../../src/schedules/schedule.js";
import { request } from "./bridge-request";

export function chooseScheduleFolder(): Promise<string | undefined> {
  return request(() => window.loom.schedules.chooseFolder());
}
export function listSchedules(): Promise<ScheduleView[]> {
  return request(() => window.loom.schedules.list());
}
export function createSchedule(input: ScheduleSaveInput): Promise<ScheduleView> {
  return request(() => window.loom.schedules.create(input));
}
export function updateSchedule(id: string, input: ScheduleSaveInput): Promise<ScheduleView> {
  return request(() => window.loom.schedules.update(id, input));
}
export function setScheduleEnabled(id: string, enabled: boolean): Promise<ScheduleView> {
  return request(() => window.loom.schedules.setEnabled(id, enabled));
}
export function deleteSchedule(id: string): Promise<void> {
  return request(() => window.loom.schedules.delete(id));
}
export function listScheduleRuns(id: string): Promise<ScheduleRun[]> {
  return request(() => window.loom.schedules.listRuns(id));
}

export function onScheduleRunsChanged(callback: (id: string) => void): () => void {
  return window.loom.schedules.onRunsChanged(callback);
}

export function runScheduleNow(id: string): Promise<RunNowResult> {
  return request(() => window.loom.schedules.runNow(id));
}
export function skipNextScheduleRun(id: string, expectedSlot: string): Promise<SkipNextResult> {
  return request(() => window.loom.schedules.skipNext(id, expectedSlot));
}
export function scheduleStatus(id: string): Promise<ScheduleStatus> {
  return request(() => window.loom.schedules.status(id));
}
export function onScheduleStatusChanged(callback: (id: string) => void): () => void {
  return window.loom.schedules.onStatusChanged(callback);
}

export function notificationsSupported(): Promise<boolean> {
  return request(() => window.loom.schedules.notificationsSupported());
}
export function onScheduleOpen(callback: (id: string | null) => void): () => void {
  return window.loom.schedules.onOpen(callback);
}

export function scheduleKeychainAvailable(): Promise<boolean> {
  return request(() => window.loom.schedules.keychainAvailable());
}
