import { S } from "../strings.js";
import { traceExportLines, type SessionTrace } from "./session-trace.js";
import type { Session } from "./session.js";

export type SessionExportFormat = "md" | "html" | "pdf";
export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
export interface SessionExportRequest {
  format: SessionExportFormat;
  sessionId: string;
  content: string;
}
export interface SessionExportResult {
  canceled: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");
function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function localDateTime(date: Date): string {
  return `${localDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function exportFilename(
  agentName: string,
  createdAt: string,
  ext: SessionExportFormat,
): string {
  const suffix = ` - ${localDate(new Date(createdAt))}`;
  const name =
    Array.from(
      agentName
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g, "-")
        .replace(/\s+/g, " ")
        .trim(),
    )
      .slice(0, 100 - suffix.length)
      .join("")
      .replace(/[. ]+$/, "") || S.sessions.export.fallbackName;
  return `${name}${suffix}.${ext}`;
}

function sessionMessageParts(session: Session) {
  const text = S.sessions.export;
  return session.messages.map((message) => {
    if (message.role === "tool")
      return {
        role: message.role,
        text: text.tool(
          message.tool.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, " "),
          message.tool.status,
        ),
      };
    if (message.role === "notice") return { role: message.role, text: message.text };
    return {
      role: message.role,
      heading:
        message.role === "user"
          ? text.you
          : session.agentName + (message.failed ? text.failed : ""),
      text:
        message.role === "agent" && message.guardrail?.held
          ? S.guardrails.held(message.guardrail.rules.join(", "))
          : message.text,
    };
  });
}

export function sessionExportParts(session: Session, now: Date) {
  const text = S.sessions.export;
  return {
    title: session.title,
    metadata: [
      { label: text.agent, value: session.agentName },
      { label: text.started, value: localDateTime(new Date(session.createdAt)) },
      { label: text.exported, value: localDateTime(now) },
    ],
    messages: sessionMessageParts(session),
  };
}

export const SESSION_SHARE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export function sessionShareParts(session: Session) {
  return {
    agentName: session.agentName,
    date: localDate(new Date(session.createdAt)),
    messages: sessionMessageParts(session).filter(
      (message) => message.role === "user" || message.role === "agent",
    ),
  };
}

export function sessionMarkdown(session: Session, now: Date, trace?: SessionTrace | null): string {
  const parts = sessionExportParts(session, now);
  return (
    [
      `# ${parts.title}`,
      parts.metadata.map(({ label, value }) => `- ${label}: ${value}`).join("\n"),
      "---",
      ...parts.messages.map((message) =>
        message.role === "notice"
          ? `*${message.text}*`
          : message.role === "tool"
            ? message.text
            : `## ${message.heading}\n\n${message.text}`,
      ),
      ...(trace
        ? [
            `## ${S.sessions.trace.label}\n\n${traceExportLines(trace)
              .map((line) => "- " + line.replace(/\n/g, " "))
              .join("\n")}`,
          ]
        : []),
    ].join("\n\n") + "\n"
  );
}
