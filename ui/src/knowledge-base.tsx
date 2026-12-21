import { useEffect, useRef, useState } from "react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { MAX_KNOWLEDGE_BASE_FILES, type KnowledgeBaseListing } from "../../src/agents/knowledge-base.js";
import { S } from "../../src/strings";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { ConfirmDialog } from "./delete-confirmation";
import { request } from "./lib/bridge-request";
import { Hint, RetryHint } from "./shared";

const text = S.knowledgeBase;
export function KnowledgeBase({ agent, onSaved }: { agent: SavedAgent; onSaved: (saved: SavedAgent) => void }) {
  const folder = agent.knowledgeBase?.folder;
  const [listing, setListing] = useState<KnowledgeBaseListing>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const statusElement = useRef<HTMLParagraphElement>(null);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setListing(undefined); setLoadError(false);
    if (folder) void request(() => window.loom.agents.knowledgeBaseFiles(agent.id)).then((value) => {
      if (!cancelled) setListing(value);
    }).catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [folder, retry]);

  function retryListing() {
    statusElement.current?.focus();
    setRetry((value) => value + 1);
  }

  async function change(remove = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(undefined); setStatus("");
    try {
      const saved = await request(() => remove ? window.loom.agents.removeKnowledgeBase(agent.id)
        : window.loom.agents.chooseKnowledgeBase(agent.id));
      if (!active.current) return;
      onSaved(saved);
      if (saved.knowledgeBase?.folder !== folder) setStatus(remove ? text.removed : text.saved);
      setConfirm(false);
    } catch {
      if (active.current) setError(remove ? text.removeError : text.chooseError);
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <>
    <Hint>{text.hint}</Hint>
    {folder && <>
      <p className="mono break-all">{folder}</p>
      <Badge className="self-start">{text.notIndexed}</Badge>
    </>}
    <div className="flex flex-wrap gap-2">
      <Button ref={chooseButton} type="button" variant="outline" size="sm" disabled={busy}
        onClick={() => void change()}>{folder ? text.change : text.choose}</Button>
      {folder && <Button ref={removeButton} type="button" variant="outline" size="sm" disabled={busy}
        onClick={() => { setError(undefined); setConfirm(true); }}>{text.remove}</Button>}
    </div>
    {folder && (loadError ? <RetryHint size="sm" onRetry={retryListing}>{text.loadError}</RetryHint>
      : !listing ? null : listing.status === "missing" ? <RetryHint size="sm" onRetry={retryListing}>{text.missing}</RetryHint> : <>
      {listing.files.length ? <ul className="min-w-0">{listing.files.map((file) => <li key={file.path} className="flex min-w-0 flex-wrap items-center gap-2 py-1">
        <span className="mono min-w-0 flex-1 break-all">{file.path}</span>
        <span className="hint">{text.types[file.type]}</span><span className="hint">{text.size(file.size)}</span>
      </li>)}</ul> : !listing.truncated && <Hint>{text.empty}</Hint>}
      {listing.skipped > 0 && <Hint>{text.skipped(listing.skipped)}</Hint>}
      {listing.truncated && <Hint>{listing.files.length >= MAX_KNOWLEDGE_BASE_FILES ? text.truncated : text.visitLimit}</Hint>}
    </>)}
    {error && !confirm && <Hint error>{error}</Hint>}
    <p ref={statusElement} tabIndex={-1} role="status" aria-live="polite" className="hint">
      {folder && !listing && !loadError ? text.loading : status}
    </p>
    <ConfirmDialog open={confirm} title={text.removeTitle} description={text.removeDescription}
      confirmLabel={text.remove} cancelLabel={text.cancel} busy={busy} error={error}
      onClose={() => { setConfirm(false); setError(undefined); }} onConfirm={() => void change(true)}
      onCloseAutoFocus={() => (removeButton.current ?? chooseButton.current)?.focus()} />
  </>;
}
