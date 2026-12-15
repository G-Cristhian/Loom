import type { StorageResult } from "../storage-result.js";
import type { Session, SessionEvent, SessionInput, SessionSummary } from "./session.js";

export interface SessionBridge {
  list(): Promise<StorageResult<SessionSummary[]>>;
  get(id: string): Promise<StorageResult<Session>>;
  send(id: string | null, input: SessionInput): Promise<StorageResult<{ sessionId: string }>>;
  onEvent(callback: (event: SessionEvent) => void): () => void;
}
