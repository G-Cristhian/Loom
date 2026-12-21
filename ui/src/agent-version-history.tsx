import { useEffect, useRef, useState } from "react";
import type { SavedAgent } from "../../src/agents/agent";
import type { VersionChange, VersionDetail, VersionEntry, VersionList } from "../../src/agents/agent-versions";
import { S } from "../../src/strings";
import { request } from "./lib/bridge-request";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { ConfirmDialog } from "./delete-confirmation";
import { Hint } from "./shared";

const text = S.agents.versions;
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Change({ change }: { change: VersionChange }) {
  const rows = Array.isArray(change.diff) ? change.diff : undefined;
  return <li className="space-y-2">
    <h3 className="font-medium">{text.change[change.kind](change.label)}</h3>
    {change.diff && !rows && <Hint>{text.tooLarge}</Hint>}
    {rows ? <div>{rows.map((row, index) => <div key={index}>
      {row.left !== undefined && <div className={`session-compare-line${row.kind !== "same" ? " session-compare-removed" : ""}`}>
        {row.kind !== "same" && <span className="sr-only">{text.removed}{" "}</span>}{row.left}
      </div>}
      {row.right !== undefined && row.kind !== "same" && <div className="session-compare-line session-compare-added">
        <span className="sr-only">{text.added}{" "}</span>{row.right}
      </div>}
    </div>)}</div> : <div className="grid gap-2 sm:grid-cols-2">
      <div><h4 className="hint">{text.previous}</h4><pre className="session-compare-plain">{change.before}</pre></div>
      <div><h4 className="hint">{text.saved}</h4><pre className="session-compare-plain">{change.after}</pre></div>
    </div>}
  </li>;
}

function VersionDialog({ id, entry, latest, onClose, onRestored, onReturnFocus }: {
  id: string; entry: VersionEntry; latest: boolean; onClose: () => void; onRestored: (agent: SavedAgent) => void; onReturnFocus: () => void;
}) {
  const [detail, setDetail] = useState<VersionDetail>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setDetail(undefined); setLoadError(false);
    void request(() => window.loom.agents.version(id, entry.file)).then((value) => {
      if (!cancelled) setDetail(value);
    }).catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [id, entry.file, retry]);
  async function restore() {
    if (busy) return;
    setBusy(true); setRestoreError(false);
    try {
      const saved = await request(() => window.loom.agents.restore(id, entry.file));
      if (mounted.current) onRestored(saved);
    } catch { if (mounted.current) setRestoreError(true); }
    finally { if (mounted.current) setBusy(false); }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl" onCloseAutoFocus={(event) => { event.preventDefault(); onReturnFocus(); }}>
      <DialogHeader><DialogTitle>{text.changesTitle}</DialogTitle>
        <DialogDescription>{date(entry.savedAt)}{": "}{entry.summary}</DialogDescription>
      </DialogHeader>
      {loadError ? <div><Hint error>{text.detailError}</Hint><Button variant="outline" onClick={() => setRetry((value) => value + 1)}>{text.retry}</Button></div>
        : !detail ? <p role="status">{text.detailLoading}</p>
          : detail.changes.length ? <ul className="space-y-5">{detail.changes.map((change, index) => <Change key={index} change={change} />)}</ul>
            : <Hint>{text.noPrevious}</Hint>}
      <DialogFooter>
        <DialogClose asChild><Button variant="outline" disabled={busy}>{text.close}</Button></DialogClose>
        {!latest && detail && <Button disabled={busy} onClick={() => { setRestoreError(false); setConfirm(true); }}>{text.restore}</Button>}
      </DialogFooter>
      <ConfirmDialog open={confirm} title={text.restoreTitle} description={text.restoreDescription}
        confirmLabel={busy ? text.restoring : text.restore} cancelLabel={text.cancel} busy={busy}
        error={restoreError ? text.restoreError : null} onClose={() => setConfirm(false)} onConfirm={() => void restore()} />
    </DialogContent>
  </Dialog>;
}

export function AgentVersionHistory({ agent, onSaved }: { agent: SavedAgent; onSaved: (agent: SavedAgent) => void }) {
  const [list, setList] = useState<VersionList>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<VersionEntry>();
  const [restored, setRestored] = useState(false);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const summary = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let cancelled = false;
    setError(false); setList(undefined);
    void request(() => window.loom.agents.versions(agent.id)).then((value) => {
      if (!cancelled) setList(value);
    }).catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [agent.id, agent.updatedAt, retry]);
  return <section className="panel p-4">
    <p role="status" aria-live="polite">{restored ? text.restored : ""}</p>
    <details>
      <summary ref={summary} className="cursor-pointer font-medium">{list ? text.count(list.versions.length) : text.title}</summary>
      {error ? <div><Hint error>{text.loadError}</Hint><Button variant="outline" onClick={() => setRetry((value) => value + 1)}>{text.retry}</Button></div>
        : !list ? <p role="status">{text.loading}</p> : <>
          {list.skipped > 0 && <Hint>{text.skipped(list.skipped)}</Hint>}
          {!list.versions.length && <Hint>{text.empty}</Hint>}
          <ul>{list.versions.map((entry) => <li key={entry.file} className="tool-row">
            <button className="flex w-full flex-wrap items-center gap-2 rounded-sm text-left focus-visible:outline-2" onClick={(event) => {
              selectedButton.current = event.currentTarget; setSelected(entry);
            }}>
              <time dateTime={entry.savedAt}>{date(entry.savedAt)}</time>
              <span className="grow">{entry.summary}</span>
              {entry.reason !== "save" && <Badge>{text.reasons[entry.reason]}</Badge>}
            </button>
          </li>)}</ul>
        </>}
    </details>
    {selected && <VersionDialog key={selected.file} id={agent.id} entry={selected} latest={!list || list.versions[0]?.file === selected.file}
      onClose={() => setSelected(undefined)} onReturnFocus={() => {
        if (selectedButton.current?.isConnected) selectedButton.current.focus();
        else summary.current?.focus();
      }} onRestored={(saved) => {
        setSelected(undefined); setRestored(true); setRetry((value) => value + 1); onSaved(saved);
      }} />}
  </section>;
}
