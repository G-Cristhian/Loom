import { useRef, useState } from "react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Hint } from "../shared";
import { request } from "../lib/bridge-request";

export function ExportAgents({ agentId = null }: { agentId?: string | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  async function save() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(false); setStatus("");
    try {
      const result = await request(() => window.loom.agents.export(agentId));
      if (!result.canceled) setStatus(S.transfer.exported(result.agents, result.schedules, result.workflows)
        + (result.skippedWorkflows ? " " + S.transfer.skippedExport(result.skippedWorkflows) : ""));
      setOpen(false);
    } catch { setError(true); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div className="form">
    <Button disabled={window.loom?.isWebBrowser} ref={trigger} variant="outline" className="self-start" onClick={() => { setError(false); setOpen(true); }}>
      {agentId === null ? S.transfer.exportAll : S.transfer.exportAgent}
    </Button>
    <p className="hint" role="status" aria-live="polite">{status}</p>
    <Dialog open={open} onOpenChange={(value) => { if (!pending.current) setOpen(value); }}>
      <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}><DialogHeader><DialogTitle>{S.transfer.exportTitle}</DialogTitle>
        <DialogDescription>{S.transfer.exportHint}</DialogDescription></DialogHeader>
        {error && <Hint error>{S.transfer.exportError}</Hint>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{S.transfer.cancel}</Button>
          <Button disabled={busy} onClick={() => void save()}>{busy ? S.transfer.exporting : S.transfer.exportConfirm}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
