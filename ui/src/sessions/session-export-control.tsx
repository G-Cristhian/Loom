import { useRef, useState } from "react";
import { S } from "../../../src/strings";
import {
  MAX_EXPORT_BYTES,
  sessionMarkdown,
  type SessionExportFormat,
} from "../../../src/sessions/session-export";
import type { Session } from "../../../src/sessions/session";
import { request } from "../lib/bridge-request";

export function SessionExportControl({
  session,
  disabled,
}: {
  session: Session;
  disabled: boolean;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<SessionExportFormat>("md");
  const [status, setStatus] = useState("");
  const failed = status === S.sessions.export.error || status === S.sessions.export.tooLarge;
  const unavailable = disabled || !session.messages.length;
  async function save() {
    if (disabled || !session.messages.length || pending.current) return;
    pending.current = true;
    setBusy(true);
    setStatus("");
    try {
      const now = new Date();
      const trace = window.loom.sessions.trace
        ? await request(() => window.loom.sessions.trace(session.id))
        : null;
      const content =
        format === "md"
          ? sessionMarkdown(session, now, trace)
          : (await import("./session-export-html")).sessionHtml(session, now, trace);
      if (new Blob([content]).size > MAX_EXPORT_BYTES) {
        setStatus(S.sessions.export.tooLarge);
        return;
      }
      const result = await request(() =>
        window.loom.sessions.export({ format, sessionId: session.id, content }),
      );
      if (!result.canceled) setStatus(S.sessions.export.success);
    } catch {
      setStatus(S.sessions.export.error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <select
        aria-label={S.sessions.export.format}
        value={format}
        className="rounded-md border bg-background px-2 py-1 text-sm disabled:opacity-50"
        disabled={unavailable}
        onChange={(event) => setFormat(event.target.value as SessionExportFormat)}
      >
        {(["md", "html", "pdf"] as const).map((format) => (
          <option key={format} value={format}>
            {S.sessions.export.formats[format]}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-busy={busy}
        disabled={unavailable}
        className="rounded-md border bg-background px-2 py-1 text-sm disabled:opacity-50"
        onClick={() => {
          void save();
        }}
      >
        {S.sessions.export.label}
      </button>
      <span
        role="status"
        aria-live="polite"
        className={failed ? "text-destructive text-sm" : "text-muted-foreground text-sm"}
      >
        {status}
      </span>
    </>
  );
}
