import type {
  Session,
  SessionEvent,
  SessionInput,
  SessionSendResult,
  SessionSummary,
  SessionTestResult,
} from "../../../src/sessions/session";
import type { AgentDraft } from "../../../src/agents/agent";
import { request } from "./bridge-request";
import type { SessionSearchResponse } from "../../../src/sessions/session-search";
import type { MemoryUpdateResult } from "../../../src/agents/agent-memory";

export const compareSessionSummaries = (a: SessionSummary, b: SessionSummary): number =>
  b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
export const listSessions = (): Promise<SessionSummary[]> =>
  request(() => window.loom.sessions.list());
export const searchSessions = (query: string): Promise<SessionSearchResponse> =>
  request(() => window.loom.sessions.search(query));
export const getSession = (id: string): Promise<Session> =>
  request(() => window.loom.sessions.get(id));
export const updateMemory = (id: string): Promise<MemoryUpdateResult> =>
  request(() => window.loom.sessions.updateMemory(id));
export const sendSession = (id: string | null, input: SessionInput): Promise<SessionSendResult> =>
  request(() => window.loom.sessions.send(id, input));
export const testAgent = (agent: AgentDraft, text: string): Promise<SessionTestResult> =>
  request(() => window.loom.sessions.test(agent, text));
export const stopAgentTest = (): Promise<void> => request(() => window.loom.sessions.stopTest());
export const onSessionEvent = (callback: (event: SessionEvent) => void): (() => void) =>
  window.loom.sessions.onEvent(callback);

export const clearSessions = (): Promise<void> => request(() => window.loom.sessions.clear());

export const stopSession = (id: string): Promise<void> =>
  request(() => window.loom.sessions.stop(id));
