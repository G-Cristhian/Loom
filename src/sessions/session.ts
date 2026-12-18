import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { normalizeUsage, type SessionUsage } from "./session-usage.js";

export const MAX_MESSAGE_TEXT = 20_000;
export const MAX_REPLY_TEXT = 200_000;
export const MAX_SESSION_MESSAGES = 1_000;
export const MAX_NOTICE_TEXT = 1_000;
export type SessionMessage = { id: string; text: string; createdAt: string } & (
  { role: "user" | "notice"; failed?: never } | { role: "agent"; failed?: true }
);
export interface Session {
  id: string; agentId: string; agentName: string; agentBackend: "claude" | "codex" | "gemini";
  projectId?: string; title: string; createdAt: string; updatedAt: string; cliSessionId?: string;
  messages: SessionMessage[];
  usage?: SessionUsage;
}
export type SessionSummary = Pick<Session, "id" | "agentId" | "agentName" | "projectId" | "title" | "updatedAt" | "usage"> & { preview: string };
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
export function sessionSummary(session: Session): SessionSummary {
  const { id, agentId, agentName, projectId, title, updatedAt } = session;
  return { id, agentId, agentName, ...(projectId ? { projectId } : {}), title, updatedAt,
    ...(session.usage ? { usage: { ...session.usage } } : {}),
    preview: (session.messages.find((message) => message.role === "user")?.text ?? "").slice(0, 120) };
}
