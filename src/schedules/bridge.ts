import type { StorageResult } from "../storage-result.js";
import type {
  RunNowResult,
  ScheduleView,
  ScheduleSaveInput,
  ScheduleRun,
  ScheduleStatus,
  SkipNextResult,
} from "./schedule.js";

export interface ScheduleBridge {
  chooseFolder(): Promise<StorageResult<string | undefined>>;
  keychainAvailable(): Promise<StorageResult<boolean>>;
  notificationsSupported(): Promise<StorageResult<boolean>>;
  onOpen(callback: (id: string | null) => void): () => void;
  list(): Promise<StorageResult<ScheduleView[]>>;
  create(input: ScheduleSaveInput): Promise<StorageResult<ScheduleView>>;
  update(id: string, input: ScheduleSaveInput): Promise<StorageResult<ScheduleView>>;
  setEnabled(id: string, enabled: boolean): Promise<StorageResult<ScheduleView>>;
  delete(id: string): Promise<StorageResult<void>>;
  onRunsChanged(callback: (id: string) => void): () => void;
  onStatusChanged(callback: (id: string) => void): () => void;
  runNow(id: string): Promise<StorageResult<RunNowResult>>;
  skipNext(id: string, expectedSlot: string): Promise<StorageResult<SkipNextResult>>;
  status(id: string): Promise<StorageResult<ScheduleStatus>>;
  listRuns(id: string): Promise<StorageResult<ScheduleRun[]>>;
}
