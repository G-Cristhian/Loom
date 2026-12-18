import type { SavedSchedule, ScheduleInput, ScheduleRun } from "../../../src/schedules/schedule.js";
import { request } from "./bridge-request";

export function listSchedules(): Promise<SavedSchedule[]> { return request(() => window.loom.schedules.list()); }
export function createSchedule(input: ScheduleInput): Promise<SavedSchedule> { return request(() => window.loom.schedules.create(input)); }
export function updateSchedule(id: string, input: ScheduleInput): Promise<SavedSchedule> { return request(() => window.loom.schedules.update(id, input)); }
export function setScheduleEnabled(id: string, enabled: boolean): Promise<SavedSchedule> { return request(() => window.loom.schedules.setEnabled(id, enabled)); }
export function deleteSchedule(id: string): Promise<void> { return request(() => window.loom.schedules.delete(id)); }
export function listScheduleRuns(id: string): Promise<ScheduleRun[]> { return request(() => window.loom.schedules.listRuns(id)); }

export function onScheduleRunsChanged(callback: (id: string) => void): () => void {
  return window.loom?.schedules.onRunsChanged(callback) ?? (() => {});
}
