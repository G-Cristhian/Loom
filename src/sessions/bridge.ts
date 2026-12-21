import type { StorageResult } from "../storage-result.js";
import type { SessionExportRequest, SessionExportResult } from "./session-export.js";
import type { MemoryUpdateResult } from "../agents/agent-memory.js";
import type { SessionSearchResponse } from "./session-search.js";
import type { Session, SessionEvent, SessionInput, SessionSendResult, SessionSummary } from "./session.js";

export interface SessionBridge {
  clear(): Promise<StorageResult<void>>;
  list(): Promise<StorageResult<SessionSummary[]>>;
  search(query: string): Promise<StorageResult<SessionSearchResponse>>;
  get(id: string): Promise<StorageResult<Session>>;
  export(input: SessionExportRequest): Promise<StorageResult<SessionExportResult>>;
  updateMemory(id: string): Promise<StorageResult<MemoryUpdateResult>>;
  send(id: string | null, input: SessionInput): Promise<StorageResult<SessionSendResult>>;
  onEvent(callback: (event: SessionEvent) => void): () => void;
}
