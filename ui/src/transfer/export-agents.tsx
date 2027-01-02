import { useRef, useState } from "react";
import { Download } from "lucide-react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Hint } from "../shared";
import { request } from "../lib/bridge-request";

export function ExportAgentsDialog({
  agentId,
  open,
  onOpenChange,
  onStatus,
  onReturnFocus,
}: {
  agentId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStatus: (status: string) => void;
  onReturnFocus: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef(false);
  function change(value: boolean) {
    if (pending.current) return;
    setError(false);
    onOpenChange(value);
  }
  async function save() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(false);
    onStatus("");
    try {
      const result = await request(() => window.loom.agents.export(agentId));
      if (!result.canceled)
        onStatus(
          S.transfer.exported(result.agents, result.schedules, result.workflows) +
            (result.skippedWorkflows
              ? " " + S.transfer.skippedExport(result.skippedWorkflows)
              : ""),
        );
      onOpenChange(false);
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{S.transfer.exportTitle}</DialogTitle>
          <DialogDescription>{S.transfer.exportHint}</DialogDescription>
        </DialogHeader>
        {error && <Hint error>{S.transfer.exportError}</Hint>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => change(false)}>
            {S.transfer.cancel}
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            {busy ? S.transfer.exporting : S.transfer.exportConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ExportAgents({ agentId = null }: { agentId?: string | null }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="form export-agents">
      <Button
        disabled={window.loom?.isWebBrowser}
        ref={trigger}
        variant="outline"
        className="self-start"
        onClick={() => setOpen(true)}
      >
        <Download aria-hidden="true" />
        {agentId === null ? S.transfer.exportAll : S.transfer.exportAgent}
      </Button>
      <p className="hint" role="status" aria-live="polite">
        {status}
      </p>
      <ExportAgentsDialog
        agentId={agentId}
        open={open}
        onOpenChange={setOpen}
        onStatus={setStatus}
        onReturnFocus={() => trigger.current?.focus()}
      />
    </div>
  );
}
