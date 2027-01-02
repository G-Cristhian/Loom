import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import {
  sessionExportParts,
  sessionShareParts,
  SESSION_SHARE_CSP,
} from "../../../src/sessions/session-export";
import { S } from "../../../src/strings";
import { traceExportLines, type SessionTrace } from "../../../src/sessions/session-trace";
import type { Session } from "../../../src/sessions/session";
import { MarkdownReply } from "./markdown-reply";

const styles = `
  :root { color-scheme: light; }
  body { margin: 3rem auto; padding: 0 1.5rem; max-width: 52rem; background: #fafbfe; color: #0b1230;
    font-family: system-ui, sans-serif; font-size: 16px; line-height: 1.6; overflow-wrap: anywhere; }
  h1, h2, h3 { line-height: 1.25; break-after: avoid; }
  h2 { margin-top: 2rem; }
  hr { border: 0; border-top: 1px solid #ccc; margin: 2rem 0; }
  h1 { font-size: clamp(1.7rem, 5vw, 2.4rem); letter-spacing: -.035em; }
  section { padding: 1.5rem; margin: 1.25rem 0; border: 1px solid #cdd3e4; border-radius: 12px; background: #fff; }
  section > h2:first-child { margin-top: 0; font-size: 1rem; color: #4b5472; }
  .metadata { padding: 1rem 1.25rem; border-left: 3px solid #042a63; border-radius: 8px; background: #e8ebf3; }
  .metadata p { margin: .25rem 0; font-size: .875rem; }
  .plain { white-space: pre-wrap; }
  pre, code { background: #f3f4f6; font-family: ui-monospace, monospace; }
  code { padding: .1rem .25rem; }
  pre { border-radius: 8px; padding: 1rem; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre code { padding: 0; }
  blockquote { margin-left: 0; padding-left: 1rem; border-left: 3px solid #ccc; }
  table { border-collapse: collapse; width: 100%; }
  th, td { padding: .4rem; border: 1px solid #ccc; text-align: left; }
  a { color: #1555a0; text-decoration: underline; }
  .hljs-keyword, .hljs-selector-tag { color: #7c3aed; }
  .hljs-string, .hljs-attr { color: #166534; }
  .hljs-number, .hljs-literal { color: #9a3412; }
  .hljs-comment { color: #616161; }
  @media (max-width: 600px) { body { margin: 1.5rem auto; padding: 0 1rem; } section { padding: 1rem; } }
  @page { margin: 18mm; }
  @media print { body { margin: 0; padding: 0; max-width: none; font-size: 11pt; background: white; } section { border: 0; border-radius: 0; padding: 0; } .metadata { background: white; } }
`;

function documentHtml(
  title: string,
  body: ReactNode,
  csp = "default-src 'none'; style-src 'unsafe-inline'",
): string {
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta httpEquiv="Content-Security-Policy" content={csp} />
          <title>{title}</title>
          <style>{styles}</style>
        </head>
        <body>{body}</body>
      </html>,
    )
  );
}

export function sessionHtml(session: Session, now: Date, trace?: SessionTrace | null): string {
  const parts = sessionExportParts(session, now);
  return documentHtml(
    parts.title,
    <>
      <h1>{parts.title}</h1>
      <div className="metadata">
        {parts.metadata.map(({ label, value }) => (
          <p key={label}>
            <strong>{label}:</strong> {value}
          </p>
        ))}
      </div>
      <hr />
      {parts.messages.map((message, index) =>
        message.role === "notice" ? (
          <p className="plain" key={index}>
            <em>{message.text}</em>
          </p>
        ) : message.role === "tool" ? (
          <p className="plain" key={index}>
            {message.text}
          </p>
        ) : (
          <section key={index}>
            <h2>{message.heading}</h2>
            {message.role === "agent" ? (
              <MarkdownReply text={message.text} />
            ) : (
              <p className="plain">{message.text}</p>
            )}
          </section>
        ),
      )}
      {trace && (
        <section>
          <h2>{S.sessions.trace.label}</h2>
          {traceExportLines(trace).map((line, index) => (
            <p key={index}>{line}</p>
          ))}
        </section>
      )}
    </>,
  );
}

export function sharedSessionHtml(session: Session): string {
  const parts = sessionShareParts(session);
  return documentHtml(
    `${parts.agentName} - ${parts.date}`,
    <>
      <h1>{parts.agentName}</h1>
      <p>{parts.date}</p>
      <hr />
      {parts.messages.map((message, index) => (
        <section key={index}>
          <h2>{message.heading}</h2>
          {message.role === "agent" ? (
            <MarkdownReply text={message.text} />
          ) : (
            <p className="plain">{message.text}</p>
          )}
        </section>
      ))}
    </>,
    SESSION_SHARE_CSP,
  );
}
