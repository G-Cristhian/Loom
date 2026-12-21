import { useRef, useState } from "react";
import { S } from "../../../src/strings";
import { sessionMarkdown, type SessionExportFormat } from "../../../src/sessions/session-export";
import type { Session } from "../../../src/sessions/session";
import { request } from "../lib/bridge-request";

export function SessionExportControl({ session, disabled }: { session: Session; disabled: boolean }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  async function save(format: SessionExportFormat) {
    if (disabled || !session.messages.length || pending.current) return;
    pending.current = true; setBusy(true); setStatus(""); setFailed(false);
    try {
      const now = new Date();
      const content = format === "md" ? sessionMarkdown(session, now)
        : (await import("./session-export-html")).sessionHtml(session, now);
      const result = await request(() => window.loom.sessions.export({ format, sessionId: session.id, content }));
      if (!result.canceled) setStatus(S.sessions.export.success);
    } catch { setStatus(S.sessions.export.error); setFailed(true); }
    finally { pending.current = false; setBusy(false); }
  }
  return <>
    <select aria-label={S.sessions.export.label} aria-busy={busy} value=""
      className="rounded-md border bg-background px-2 py-1 text-sm disabled:opacity-50"
      disabled={disabled || !session.messages.length || busy}
      onChange={(event) => { void save(event.target.value as SessionExportFormat); }}>
      <option value="" disabled>{S.sessions.export.label}</option>
      {(["md", "html", "pdf"] as const).map((format) => <option key={format} value={format}>{S.sessions.export.formats[format]}</option>)}
    </select>
    <span role="status" aria-live="polite" className={failed ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>{status}</span>
  </>;
}
