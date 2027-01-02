import { MAX_HELPER_CALLS } from "../agents/agent.js";
import { normalizeGuardrailSummary, type GuardrailSummary } from "../guardrails/guardrails.js";
import { RUN_TIMEOUT_MS, RUN_TIMEOUT_GRACE_MS } from "../turn-timeouts.js";
import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object, validSlugId } from "../text-validation.js";
import { normalizeUsage, type SessionUsage } from "./session-usage.js";
import {
  MAX_TOOL_INPUT,
  MAX_TOOL_OUTPUT,
  type CustomTool,
  type ToolStatus,
} from "../tools/custom-tool.js";
import { normalizeSessionTags } from "./session-tags.js";
import {
  imageInputs,
  messageAttachments,
  type SessionAttachment,
  type SessionImageInput,
} from "./session-images.js";

export const MAX_KNOWLEDGE_KEYS = 500;
export const MAX_MESSAGE_TEXT = 20_000;
export const MAX_REPLY_TEXT = 200_000;
export const MAX_SESSION_MESSAGES = 1_000;
export const MAX_NOTICE_TEXT = 1_000;
export const MAX_CONTINUATION_CONTEXT = 40_000;
export type SessionMessage = { id: string; text: string; createdAt: string } & (
  | { role: "user"; failed?: never; attachments?: SessionAttachment[] }
  | { role: "notice"; failed?: never }
  | { role: "agent"; failed?: true; guardrail?: GuardrailSummary }
  | {
      role: "tool";
      failed?: never;
      tool: {
        name: string;
        type: CustomTool["type"];
        input?: string;
        status: ToolStatus;
        detail?: string;
        durationMs: number;
        helper?: { name: string; childSessionId?: string };
      };
    }
);
export interface Session {
  id: string;
  agentId: string;
  agentName: string;
  agentBackend: "claude" | "codex" | "gemini";
  projectId?: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  cliSessionId?: string;
  messages: SessionMessage[];
  restartAfterStop?: true;
  knowledgeKeys?: string[];
  usage?: SessionUsage;
  continuedFrom?: { sessionId: string; title: string; context: string };
  tags?: string[];
  hidden?: true;
  parentSessionId?: string;
  childSessionIds?: string[];
  helperCallCount?: number;
}
export interface SessionRunSummary {
  started: string;
  durationMs?: number;
  failed: boolean;
}
export type SessionSummary = Pick<
  Session,
  "id" | "agentId" | "agentName" | "projectId" | "title" | "createdAt" | "updatedAt" | "usage"
> & {
  preview: string;
  runs: SessionRunSummary[];
  tags?: string[];
};
export interface CachedSessionSummary {
  summary: SessionSummary;
  unansweredRunStarted?: string;
  unansweredRunUpdatedAt?: string;
}
export type SessionSendResult =
  { sessionId: string } | { error: "unsupported" | "importedReviewRequired" };
export interface SessionTestResult {
  text: string;
  prompt: string;
}
export const isSessionBackend = (id: unknown): id is Session["agentBackend"] =>
  id === "claude" || id === "codex" || id === "gemini";
export const sessionAtLimit = (session: Session, notices = 0): boolean =>
  session.messages.length + notices > MAX_SESSION_MESSAGES - 2;
export interface SessionInput {
  agentId: string;
  projectId?: string;
  text: string;
  continueFrom?: string;
  images?: SessionImageInput[];
}
export type SessionErrorCode =
  | "unsupported"
  | "notInstalled"
  | "notConnected"
  | "failed"
  | "timeout"
  | "busy"
  | "continuationTooLarge"
  | "importedReviewRequired"
  | "projectFolderUnavailable";
export type SessionEvent = { sessionId: string } & (
  | { type: "started" }
  | { type: "delta"; text: string; replace?: true }
  | { type: "message"; message: SessionMessage }
  | { type: "done"; message: SessionMessage }
  | { type: "error"; code: SessionErrorCode; reason?: string }
);

export function sessionText(value: unknown, max = MAX_MESSAGE_TEXT): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new StorageError("invalid");
  return value;
}
export function sessionId(value: unknown): string {
  if (!validSlugId(value)) throw new StorageError("invalid");
  return value;
}
export function cliSessionId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(value))
    throw new StorageError("invalid");
  return value;
}
export function sessionInput(input: unknown): SessionInput {
  const raw = object(input);
  return {
    agentId: sessionId(raw.agentId),
    text: sessionText(raw.text),
    ...(raw.continueFrom === undefined ? {} : { continueFrom: sessionId(raw.continueFrom) }),
    ...(raw.projectId === undefined ? {} : { projectId: sessionId(raw.projectId) }),
    ...(raw.images === undefined ? {} : { images: imageInputs(raw.images) }),
  };
}
export function normalizeMessage(input: unknown): SessionMessage {
  const raw = object(input);
  if (raw.attachments !== undefined && raw.role !== "user") throw new StorageError("invalid");
  if (raw.role === "tool") {
    const tool = object(raw.tool);
    if (
      raw.failed !== undefined ||
      typeof raw.text !== "string" ||
      new TextEncoder().encode(raw.text).length > MAX_TOOL_OUTPUT ||
      typeof tool.name !== "string" ||
      tool.name.length > MAX_REPLY_TEXT ||
      (tool.type !== "http" && tool.type !== "script" && tool.type !== "file") ||
      (tool.status !== "ok" &&
        tool.status !== "failed" &&
        tool.status !== "timeout" &&
        tool.status !== "refused" &&
        tool.status !== "running" &&
        tool.status !== "stopped") ||
      (tool.input !== undefined &&
        (typeof tool.input !== "string" || tool.input.length > MAX_TOOL_INPUT)) ||
      (tool.detail !== undefined &&
        (typeof tool.detail !== "string" || tool.detail.length > MAX_NOTICE_TEXT)) ||
      typeof tool.durationMs !== "number" ||
      !Number.isFinite(tool.durationMs) ||
      tool.durationMs < 0
    )
      throw new StorageError("invalid");
    const helper = tool.helper === undefined ? undefined : object(tool.helper);
    if (helper && (typeof helper.name !== "string" || helper.name.length > 200))
      throw new StorageError("invalid");
    return {
      id: sessionId(raw.id),
      role: "tool",
      text: raw.text,
      createdAt: normalizeCreatedAt(raw.createdAt),
      tool: {
        name: tool.name,
        type: tool.type,
        status: tool.status,
        durationMs: tool.durationMs,
        ...(helper
          ? {
              helper: {
                name: helper.name as string,
                ...(helper.childSessionId === undefined
                  ? {}
                  : { childSessionId: sessionId(helper.childSessionId) }),
              },
            }
          : {}),
        ...(tool.input === undefined ? {} : { input: tool.input as string }),
        ...(tool.detail === undefined ? {} : { detail: tool.detail as string }),
      },
    };
  }
  if (raw.role !== "user" && raw.role !== "agent" && raw.role !== "notice")
    throw new StorageError("invalid");
  if (raw.failed !== undefined && (raw.failed !== true || raw.role !== "agent"))
    throw new StorageError("invalid");
  if (raw.guardrail !== undefined && raw.role !== "agent") throw new StorageError("invalid");
  const guardrail =
    raw.guardrail === undefined ? undefined : normalizeGuardrailSummary(raw.guardrail);
  const base = {
    id: sessionId(raw.id),
    text: sessionText(
      raw.text,
      raw.role === "notice"
        ? MAX_NOTICE_TEXT
        : raw.role === "user"
          ? MAX_MESSAGE_TEXT
          : MAX_REPLY_TEXT,
    ),
    createdAt: normalizeCreatedAt(raw.createdAt),
  };
  return raw.role === "agent"
    ? {
        ...base,
        role: "agent",
        ...(raw.failed ? { failed: true } : {}),
        ...(guardrail ? { guardrail } : {}),
      }
    : raw.role === "user"
      ? {
          ...base,
          role: "user",
          ...(raw.attachments === undefined
            ? {}
            : { attachments: messageAttachments(raw.attachments, base.id) }),
        }
      : { ...base, role: raw.role };
}
export function normalizeSession(input: unknown): Session {
  const raw = object(input);
  if (!isSessionBackend(raw.agentBackend)) throw new StorageError("invalid");
  if (!Array.isArray(raw.messages) || raw.messages.length > MAX_SESSION_MESSAGES)
    throw new StorageError("invalid");
  const messages = raw.messages.map(normalizeMessage);
  if (new Set(messages.map((message) => message.id)).size !== messages.length)
    throw new StorageError("invalid");
  if (
    raw.knowledgeKeys !== undefined &&
    (!Array.isArray(raw.knowledgeKeys) ||
      raw.knowledgeKeys.length > MAX_KNOWLEDGE_KEYS ||
      !raw.knowledgeKeys.every((key) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key)))
  )
    throw new StorageError("invalid");
  const usage = normalizeUsage(raw.usage);
  let continuedFrom: Session["continuedFrom"];
  if (raw.continuedFrom !== undefined) {
    const previous = object(raw.continuedFrom);
    if (typeof previous.context !== "string" || previous.context.length > MAX_CONTINUATION_CONTEXT)
      throw new StorageError("invalid");
    continuedFrom = {
      sessionId: sessionId(previous.sessionId),
      title: fieldText(previous.title, { kind: "text", maxLength: 60, required: true }),
      context: previous.context,
    };
  }
  if (raw.restartAfterStop !== undefined && raw.restartAfterStop !== true)
    throw new StorageError("invalid");
  if (raw.hidden !== undefined && raw.hidden !== true) throw new StorageError("invalid");
  const tags = raw.tags === undefined ? [] : normalizeSessionTags(raw.tags);
  if (
    raw.childSessionIds !== undefined &&
    (!Array.isArray(raw.childSessionIds) ||
      raw.childSessionIds.length > 1000 ||
      new Set(raw.childSessionIds).size !== raw.childSessionIds.length)
  )
    throw new StorageError("invalid");
  if (
    raw.helperCallCount !== undefined &&
    (!Number.isSafeInteger(raw.helperCallCount) ||
      (raw.helperCallCount as number) < 0 ||
      (raw.helperCallCount as number) > MAX_HELPER_CALLS)
  )
    throw new StorageError("invalid");
  return {
    id: sessionId(raw.id),
    agentId: sessionId(raw.agentId),
    agentName: fieldText(raw.agentName, { kind: "text", maxLength: 200, required: true }),
    agentBackend: raw.agentBackend,
    title: fieldText(raw.title, { kind: "text", maxLength: 60, required: true }),
    createdAt: normalizeCreatedAt(raw.createdAt),
    updatedAt: normalizeCreatedAt(raw.updatedAt),
    messages,
    ...(usage === undefined ? {} : { usage }),
    ...(raw.knowledgeKeys === undefined ? {} : { knowledgeKeys: raw.knowledgeKeys as string[] }),
    ...(raw.restartAfterStop ? { restartAfterStop: true as const } : {}),
    ...(raw.hidden ? { hidden: true as const } : {}),
    ...(raw.parentSessionId === undefined
      ? {}
      : { parentSessionId: sessionId(raw.parentSessionId) }),
    ...(raw.childSessionIds === undefined
      ? {}
      : { childSessionIds: (raw.childSessionIds as unknown[]).map(sessionId) }),
    ...(raw.helperCallCount === undefined
      ? {}
      : { helperCallCount: raw.helperCallCount as number }),
    ...(continuedFrom === undefined ? {} : { continuedFrom }),
    ...(raw.projectId === undefined ? {} : { projectId: sessionId(raw.projectId) }),
    ...(raw.cliSessionId === undefined ? {} : { cliSessionId: cliSessionId(raw.cliSessionId) }),
    ...(tags.length ? { tags } : {}),
  };
}
export function cacheSessionSummary(session: Session): CachedSessionSummary {
  const { id, agentId, agentName, projectId, title, createdAt, updatedAt } = session;
  const runs: SessionRunSummary[] = [];
  let pending: SessionMessage | undefined;
  let answer: SessionMessage | undefined;
  let waiting = false;
  let progress: string | undefined;
  let preview: string | undefined;
  function finishRun() {
    if (!pending) return;
    const duration =
      answer && !waiting ? Date.parse(answer.createdAt) - Date.parse(pending.createdAt) : NaN;
    runs.push({
      started: pending.createdAt,
      failed: !answer || waiting || answer.failed === true,
      ...(Number.isFinite(duration) && duration >= 0 ? { durationMs: duration } : {}),
    });
  }
  for (const message of session.messages) {
    if (message.role === "notice") continue;
    if (message.role === "tool") {
      if (pending) {
        waiting = true;
        progress = message.createdAt;
      }
      continue;
    }
    if (message.role === "user") {
      finishRun();
      pending = message;
      answer = undefined;
      waiting = false;
      progress = undefined;
      preview ??= message.text.slice(0, 120);
    } else if (pending && (!answer || waiting)) {
      answer = message;
      waiting = false;
    }
  }
  if (answer && !waiting) {
    finishRun();
    pending = undefined;
  }
  return {
    summary: {
      id,
      agentId,
      agentName,
      ...(projectId ? { projectId } : {}),
      title,
      createdAt,
      updatedAt,
      ...(session.usage ? { usage: { ...session.usage } } : {}),
      preview: preview ?? "",
      runs,
      ...(session.tags?.length ? { tags: [...session.tags] } : {}),
    },
    ...(pending
      ? {
          unansweredRunStarted: pending.createdAt,
          ...(progress ? { unansweredRunUpdatedAt: progress } : {}),
        }
      : {}),
  };
}

export function readSessionSummary(
  { summary, unansweredRunStarted, unansweredRunUpdatedAt }: CachedSessionSummary,
  now = Date.now(),
): SessionSummary {
  const runs = summary.runs.map((run) => ({ ...run }));
  if (
    unansweredRunStarted !== undefined &&
    !(
      now - Date.parse(unansweredRunUpdatedAt ?? unansweredRunStarted) <
      RUN_TIMEOUT_MS + RUN_TIMEOUT_GRACE_MS
    )
  ) {
    runs.push({ started: unansweredRunStarted, failed: true });
  }
  return {
    ...summary,
    runs,
    ...(summary.usage ? { usage: { ...summary.usage } } : {}),
    ...(summary.tags ? { tags: [...summary.tags] } : {}),
  };
}

export function sessionSummary(session: Session, now = Date.now()): SessionSummary {
  return readSessionSummary(cacheSessionSummary(session), now);
}
