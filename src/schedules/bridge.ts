import type { StorageResult } from "../storage-result.js";
import type { RunNowResult, SavedSchedule, ScheduleInput, ScheduleRun, ScheduleStatus, SkipNextResult } from "./schedule.js";

export interface ScheduleBridge {
  notificationsSupported(): Promise<StorageResult<boolean>>;
  onOpen(callback: (id: string | null) => void): () => void;
  list(): Promise<StorageResult<SavedSchedule[]>>;
  create(input: ScheduleInput): Promise<StorageResult<SavedSchedule>>;
  update(id: string, input: ScheduleInput): Promise<StorageResult<SavedSchedule>>;
  setEnabled(id: string, enabled: boolean): Promise<StorageResult<SavedSchedule>>;
  delete(id: string): Promise<StorageResult<void>>;
  onRunsChanged(callback: (id: string) => void): () => void;
  onStatusChanged(callback: (id: string) => void): () => void;
  runNow(id: string): Promise<StorageResult<RunNowResult>>;
  skipNext(id: string, expectedSlot: string): Promise<StorageResult<SkipNextResult>>;
  status(id: string): Promise<StorageResult<ScheduleStatus>>;
  listRuns(id: string): Promise<StorageResult<ScheduleRun[]>>;
}
