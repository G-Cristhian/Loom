import type { StorageResult } from "../storage-result.js";
import type { SavedSchedule, ScheduleInput, ScheduleRun } from "./schedule.js";

export interface ScheduleBridge {
  list(): Promise<StorageResult<SavedSchedule[]>>;
  create(input: ScheduleInput): Promise<StorageResult<SavedSchedule>>;
  update(id: string, input: ScheduleInput): Promise<StorageResult<SavedSchedule>>;
  setEnabled(id: string, enabled: boolean): Promise<StorageResult<SavedSchedule>>;
  delete(id: string): Promise<StorageResult<void>>;
  onRunsChanged(callback: (id: string) => void): () => void;
  listRuns(id: string): Promise<StorageResult<ScheduleRun[]>>;
}
