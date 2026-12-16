import type { StorageResult } from "../storage-result.js";
import type { Session, SessionEvent, SessionInput, SessionSendResult, SessionSummary } from "./session.js";

export interface SessionBridge {
  clear(): Promise<StorageResult<void>>;
  list(): Promise<StorageResult<SessionSummary[]>>;
  get(id: string): Promise<StorageResult<Session>>;
  send(id: string | null, input: SessionInput): Promise<StorageResult<SessionSendResult>>;
  onEvent(callback: (event: SessionEvent) => void): () => void;
}
