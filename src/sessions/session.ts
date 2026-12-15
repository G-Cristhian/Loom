import { StorageError } from "../storage-result.js";
import { normalizeCreatedAt, object, validSlugId } from "../text-validation.js";

export const MAX_MESSAGE_TEXT = 20_000;
export const MAX_REPLY_TEXT = 200_000;
export const MAX_SESSION_MESSAGES = 1_000;
export interface SessionMessage { id: string; role: "user" | "agent"; text: string; createdAt: string; failed?: true }
export interface Session {
  id: string; agentId: string; agentName: string; agentBackend: "claude" | "codex";
  projectId?: string; title: string; createdAt: string; updatedAt: string; cliSessionId?: string;
  messages: SessionMessage[];
}
export type SessionSummary = Pick<Session, "id" | "agentId" | "agentName" | "projectId" | "title" | "updatedAt"> & { preview: string };
export interface SessionInput { agentId: string; projectId?: string; text: string }
export type SessionErrorCode = "unsupported" | "notInstalled" | "notConnected" | "failed" | "timeout" | "busy";
export type SessionEvent = { sessionId: string } & (
  { type: "started" } | { type: "delta"; text: string } | { type: "done"; message: SessionMessage } | { type: "error"; code: SessionErrorCode }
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
  if (raw.role !== "user" && raw.role !== "agent") throw new StorageError("invalid");
  if (raw.failed !== undefined && (raw.failed !== true || raw.role !== "agent")) throw new StorageError("invalid");
  return { id: sessionId(raw.id), role: raw.role, text: sessionText(raw.text, raw.role === "user" ? MAX_MESSAGE_TEXT : MAX_REPLY_TEXT),
    createdAt: normalizeCreatedAt(raw.createdAt), ...(raw.failed ? { failed: true } : {}) };
}
export function normalizeSession(input: unknown): Session {
  const raw = object(input);
  if (raw.agentBackend !== "claude" && raw.agentBackend !== "codex") throw new StorageError("invalid");
  if (!Array.isArray(raw.messages) || raw.messages.length > MAX_SESSION_MESSAGES) throw new StorageError("invalid");
  const messages = raw.messages.map(normalizeMessage);
  if (new Set(messages.map((message) => message.id)).size !== messages.length) throw new StorageError("invalid");
  return { id: sessionId(raw.id), agentId: sessionId(raw.agentId), agentName: sessionText(raw.agentName, 200),
    agentBackend: raw.agentBackend, title: sessionText(raw.title, 60),
    createdAt: normalizeCreatedAt(raw.createdAt), updatedAt: normalizeCreatedAt(raw.updatedAt), messages,
    ...(raw.projectId === undefined ? {} : { projectId: sessionId(raw.projectId) }),
    ...(raw.cliSessionId === undefined ? {} : { cliSessionId: cliSessionId(raw.cliSessionId) }) };
}
export function sessionSummary(session: Session): SessionSummary {
  const { id, agentId, agentName, projectId, title, updatedAt } = session;
  return { id, agentId, agentName, ...(projectId ? { projectId } : {}), title, updatedAt,
    preview: (session.messages.find((message) => message.role === "user")?.text ?? "").slice(0, 120) };
}
