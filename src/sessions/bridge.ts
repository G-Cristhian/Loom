import type { SessionTrace } from "./session-trace.js";
import type { StorageResult } from "../storage-result.js";
import type {
  SessionShareRequest,
  SessionShareResult,
  SessionShareStatus,
} from "./session-share.js";
import type { SessionExportRequest, SessionExportResult } from "./session-export.js";
import type { AgentDraft } from "../agents/agent.js";
import type { MemoryUpdateResult } from "../agents/agent-memory.js";
import type { SessionSearchResponse } from "./session-search.js";
import type {
  Session,
  SessionEvent,
  SessionInput,
  SessionSendResult,
  SessionSummary,
  SessionTestResult,
} from "./session.js";

export interface SessionShareBridge {
  start(input: SessionShareRequest): Promise<StorageResult<SessionShareResult>>;
  stop(): Promise<StorageResult<void>>;
  status(): Promise<StorageResult<SessionShareStatus | null>>;
  onChanged(callback: (status: SessionShareStatus | null) => void): () => void;
}

export interface SessionBridge {
  clear(): Promise<StorageResult<void>>;
  list(): Promise<StorageResult<SessionSummary[]>>;
  search(query: string): Promise<StorageResult<SessionSearchResponse>>;
  trace(id: string): Promise<StorageResult<SessionTrace | null>>;
  get(id: string): Promise<StorageResult<Session>>;
  export(input: SessionExportRequest): Promise<StorageResult<SessionExportResult>>;
  updateMemory(id: string): Promise<StorageResult<MemoryUpdateResult>>;
  stop(id: string): Promise<StorageResult<void>>;
  send(id: string | null, input: SessionInput): Promise<StorageResult<SessionSendResult>>;
  test(agent: AgentDraft, text: string): Promise<StorageResult<SessionTestResult>>;
  stopTest(): Promise<StorageResult<void>>;
  onEvent(callback: (event: SessionEvent) => void): () => void;
  setTags(id: string, tags: string[]): Promise<StorageResult<Session>>;
  attachment(id: string, file: string): Promise<StorageResult<string>>;
}
