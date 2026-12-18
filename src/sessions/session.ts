import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { normalizeUsage, type SessionUsage } from "./session-usage.js";

export const MAX_MESSAGE_TEXT = 20_000;
export const MAX_REPLY_TEXT = 200_000;
export const MAX_SESSION_MESSAGES = 1_000;
export const MAX_NOTICE_TEXT = 1_000;
// Manual turns use 10 minutes; schedules and workflows use RUN_TIMEOUT_MS (15 minutes).
export const LONGEST_TURN_TIMEOUT_MS = 15 * 60_000;
export type SessionMessage = { id: string; text: string; createdAt: string } & (
  { role: "user" | "notice"; failed?: never } | { role: "agent"; failed?: true }
);
export interface Session {
  id: string; agentId: string; agentName: string; agentBackend: "claude" | "codex" | "gemini";
  projectId?: string; title: string; createdAt: string; updatedAt: string; cliSessionId?: string;
  messages: SessionMessage[];
  usage?: SessionUsage;
}
export interface SessionRunSummary { started: string; durationMs?: number; failed: boolean }
export type SessionSummary = Pick<Session, "id" | "agentId" | "agentName" | "projectId" | "title" | "createdAt" | "updatedAt" | "usage"> & {
  preview: string; runs: SessionRunSummary[];
};
export interface CachedSessionSummary { summary: SessionSummary; unansweredRunStarted?: string }
export type SessionSendResult = { sessionId: string } | { error: "unsupported" };
export const isSessionBackend = (id: unknown): id is Session["agentBackend"] => id === "claude" || id === "codex" || id === "gemini";
export const sessionAtLimit = (session: Session, notices = 0): boolean => session.messages.length + notices > MAX_SESSION_MESSAGES - 2;
export interface SessionInput { agentId: string; projectId?: string; text: string }
export type SessionErrorCode = "unsupported" | "notInstalled" | "notConnected" | "failed" | "timeout" | "busy";
export type SessionEvent = { sessionId: string } & (
  { type: "started" } | { type: "delta"; text: string; replace?: true } | { type: "done"; message: SessionMessage } | { type: "error"; code: SessionErrorCode }
);

export function sessionText(value: unknown, max = MAX_MESSAGE_TEXT): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new StorageError("invalid");
  return value;
}
export function sessionId(value: unknown): string {
  if (!validSlugId(value)) throw new StorageError("invalid");
  return value;
}
export function cliSessionId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value)) throw new StorageError("invalid");
  return value;
}
export function sessionInput(input: unknown): SessionInput {
  const raw = object(input);
  return { agentId: sessionId(raw.agentId), text: sessionText(raw.text),
    ...(raw.projectId === undefined ? {} : { projectId: sessionId(raw.projectId) }) };
}
export function normalizeMessage(input: unknown): SessionMessage {
  const raw = object(input);
  if (raw.role !== "user" && raw.role !== "agent" && raw.role !== "notice") throw new StorageError("invalid");
  if (raw.failed !== undefined && (raw.failed !== true || raw.role !== "agent")) throw new StorageError("invalid");
  const base = { id: sessionId(raw.id), text: sessionText(raw.text, raw.role === "notice" ? MAX_NOTICE_TEXT : raw.role === "user" ? MAX_MESSAGE_TEXT : MAX_REPLY_TEXT),
    createdAt: normalizeCreatedAt(raw.createdAt) };
  return raw.role === "agent" ? { ...base, role: "agent", ...(raw.failed ? { failed: true } : {}) } : { ...base, role: raw.role };
}
export function normalizeSession(input: unknown): Session {
  const raw = object(input);
  if (!isSessionBackend(raw.agentBackend)) throw new StorageError("invalid");
  if (!Array.isArray(raw.messages) || raw.messages.length > MAX_SESSION_MESSAGES) throw new StorageError("invalid");
  const messages = raw.messages.map(normalizeMessage);
  if (new Set(messages.map((message) => message.id)).size !== messages.length) throw new StorageError("invalid");
  const usage = normalizeUsage(raw.usage);
  return { id: sessionId(raw.id), agentId: sessionId(raw.agentId), agentName: fieldText(raw.agentName, { kind: "text", maxLength: 200, required: true }),
    agentBackend: raw.agentBackend, title: fieldText(raw.title, { kind: "text", maxLength: 60, required: true }),
    createdAt: normalizeCreatedAt(raw.createdAt), updatedAt: normalizeCreatedAt(raw.updatedAt), messages,
    ...(usage === undefined ? {} : { usage }),
    ...(raw.projectId === undefined ? {} : { projectId: sessionId(raw.projectId) }),
    ...(raw.cliSessionId === undefined ? {} : { cliSessionId: cliSessionId(raw.cliSessionId) }) };
}
/** One pass; the existing MAX_SESSION_MESSAGES limit also bounds the run array. */
export function cacheSessionSummary(session: Session): CachedSessionSummary {
  const { id, agentId, agentName, projectId, title, createdAt, updatedAt } = session;
  const runs: SessionRunSummary[] = [];
  let pending: SessionMessage | undefined;
  let preview: string | undefined;
  for (const message of session.messages) {
    if (message.role === "notice") continue;
    if (pending) {
      const duration = message.role === "agent" ? Date.parse(message.createdAt) - Date.parse(pending.createdAt) : NaN;
      runs.push({ started: pending.createdAt, failed: message.role !== "agent" || message.failed === true,
        ...(Number.isFinite(duration) && duration >= 0 ? { durationMs: duration } : {}) });
    }
    pending = message.role === "user" ? message : undefined;
    if (message.role === "user") preview ??= message.text.slice(0, 120);
  }
  return { summary: { id, agentId, agentName, ...(projectId ? { projectId } : {}), title, createdAt, updatedAt,
    ...(session.usage ? { usage: { ...session.usage } } : {}),
    preview: preview ?? "", runs }, ...(pending ? { unansweredRunStarted: pending.createdAt } : {}) };
}

/** Resolve the time-dependent last run on every list, without rereading or writing files. */
export function readSessionSummary({ summary, unansweredRunStarted }: CachedSessionSummary, now = Date.now()): SessionSummary {
  const runs = summary.runs.map((run) => ({ ...run }));
  if (unansweredRunStarted !== undefined && !(now - Date.parse(unansweredRunStarted) < LONGEST_TURN_TIMEOUT_MS)) {
    runs.push({ started: unansweredRunStarted, failed: true });
  }
  return { ...summary, runs, ...(summary.usage ? { usage: { ...summary.usage } } : {}) };
}

export function sessionSummary(session: Session, now = Date.now()): SessionSummary {
  return readSessionSummary(cacheSessionSummary(session), now);
}
