import type { Session, SessionEvent, SessionInput, SessionSendResult, SessionSummary } from "../../../src/sessions/session";
import { request } from "./bridge-request";

export const listSessions = (): Promise<SessionSummary[]> => request(() => window.loom.sessions.list());
export const getSession = (id: string): Promise<Session> => request(() => window.loom.sessions.get(id));
export const sendSession = (id: string | null, input: SessionInput): Promise<SessionSendResult> => request(() => window.loom.sessions.send(id, input));
export const onSessionEvent = (callback: (event: SessionEvent) => void): (() => void) => window.loom.sessions.onEvent(callback);

export const clearSessions = (): Promise<void> => request(() => window.loom.sessions.clear());
