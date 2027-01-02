import { MAX_KNOWLEDGE_BASE_FILES } from "../../src/agents/knowledge-limits.js";
import { useEffect, useRef, useState } from "react";
import type { KnowledgeBaseStatus } from "../../src/agents/knowledge-index.js";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { KnowledgeBaseListing } from "../../src/agents/knowledge-base.js";
import { S } from "../../src/strings";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { ConfirmDialog } from "./delete-confirmation";
import { request } from "./lib/bridge-request";
import { Hint, RetryHint } from "./shared";

const text = S.knowledgeBase;
export function KnowledgeBase({
  agent,
  onSaved,
}: {
  agent: SavedAgent;
  onSaved: (saved: SavedAgent) => void;
}) {
  const folder = agent.knowledgeBase?.folder;
  const [listing, setListing] = useState<KnowledgeBaseListing>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState("");
  const [indexStatus, setIndexStatus] = useState<KnowledgeBaseStatus>({ state: "notIndexed" });
  const reindexRequest = useRef(async () => {});
  const lastIndexState = useRef<KnowledgeBaseStatus["state"] | undefined>(undefined);
  const [confirm, setConfirm] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const statusElement = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setListing(undefined);
    setLoadError(false);
    if (folder)
      void request(() => window.loom.agents.knowledgeBaseFiles(agent.id))
        .then((value) => {
          if (!cancelled) setListing(value);
        })
        .catch(() => {
          if (!cancelled) setLoadError(true);
        });
    return () => {
      cancelled = true;
    };
  }, [folder, retry]);

  function retryListing() {
    statusElement.current?.focus();
    setRetry((value) => value + 1);
  }

  function applyStatus(value: KnowledgeBaseStatus) {
    if (lastIndexState.current !== undefined && lastIndexState.current !== value.state) {
      if (value.state === "indexing") setStatus(text.indexingStarted);
      if (lastIndexState.current === "indexing" && value.state === "indexed")
        setStatus(text.indexingFinished);
      if (lastIndexState.current === "indexing" && value.state === "chunked" && value.embedError)
        setStatus(text.embedError[value.embedError]);
      if (lastIndexState.current === "indexing" && value.state === "failed")
        setStatus(text.indexError);
    }
    lastIndexState.current = value.state;
    setIndexStatus(value);
  }

  useEffect(() => {
    let cancelled = false,
      received = false;
    let invalidateResponse = () => {};
    lastIndexState.current = undefined;
    reindexRequest.current = async () => {
      received = true;
      let superseded = false;
      invalidateResponse = () => {
        superseded = true;
      };
      try {
        const value = await request(() => window.loom.agents.reindexKnowledgeBase(agent.id));
        if (!cancelled && !superseded) applyStatus(value);
      } catch {
        if (!cancelled && !superseded) applyStatus({ state: "failed" });
      }
    };
    setIndexStatus({ state: folder ? "notIndexed" : "none" });
    if (!folder)
      return () => {
        cancelled = true;
      };
    const off = window.loom.agents.onKnowledgeBaseChanged((event) => {
      if (cancelled || event.agentId !== agent.id) return;
      received = true;
      invalidateResponse();
      applyStatus(event);
      if (event.state === "chunked" || event.state === "indexed") setRetry((value) => value + 1);
    });
    void request(() => window.loom.agents.checkKnowledgeBase(agent.id))
      .then((value) => {
        if (!cancelled && !received) applyStatus(value);
      })
      .catch(() => {
        if (!cancelled && !received) applyStatus({ state: "failed" });
      });
    return () => {
      cancelled = true;
      off();
    };
  }, [agent.id, folder]);

  async function reindex() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    statusElement.current?.focus();
    try {
      await reindexRequest.current();
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function change(remove = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    setStatus("");
    try {
      const saved = await request(() =>
        remove
          ? window.loom.agents.removeKnowledgeBase(agent.id)
          : window.loom.agents.chooseKnowledgeBase(agent.id),
      );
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

  return (
    <>
      <Hint>{text.hint}</Hint>
      {folder && (
        <>
          <p className="mono break-all">{folder}</p>
          <Badge className="self-start">
            {indexStatus.state === "indexing"
              ? text.indexing
              : indexStatus.state === "indexed"
                ? text.indexed
                : indexStatus.state === "chunked"
                  ? text.chunked
                  : indexStatus.state === "failed"
                    ? text.failed
                    : text.notIndexed}
          </Badge>
          {indexStatus.state === "indexing" && (
            <p className="hint">
              {indexStatus.phase === "model"
                ? indexStatus.downloading
                  ? text.downloading
                  : text.model
                : indexStatus.phase === "embedding"
                  ? text.embedding(indexStatus.done, indexStatus.total)
                  : text.reading(indexStatus.done, indexStatus.total)}
            </p>
          )}
          {(indexStatus.state === "chunked" || indexStatus.state === "indexed") && (
            <>
              <Hint>{text.chunkSummary(indexStatus.chunks, indexStatus.files)}</Hint>
              {indexStatus.noText > 0 && <Hint>{text.noText(indexStatus.noText)}</Hint>}
              {indexStatus.tooLarge > 0 && <Hint>{text.tooLarge(indexStatus.tooLarge)}</Hint>}
              {indexStatus.error > 0 && <Hint>{text.readErrors(indexStatus.error)}</Hint>}
              {indexStatus.truncated && <Hint>{text.chunkLimit}</Hint>}
              {indexStatus.state === "chunked" && indexStatus.embedError && (
                <Hint error>{text.embedError[indexStatus.embedError]}</Hint>
              )}
            </>
          )}
          {indexStatus.state === "failed" && <Hint error>{text.indexError}</Hint>}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={chooseButton}
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || window.loom?.isWebBrowser}
          onClick={() => void change()}
        >
          {folder ? text.change : text.choose}
        </Button>
        {folder && (
          <Button
            ref={removeButton}
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setError(undefined);
              setConfirm(true);
            }}
          >
            {text.remove}
          </Button>
        )}
        {folder && indexStatus.state !== "indexing" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void reindex()}
          >
            {indexStatus.state === "failed" ? S.common.retry : text.reindex}
          </Button>
        )}
      </div>
      {folder &&
        (loadError ? (
          <RetryHint size="sm" onRetry={retryListing}>
            {text.loadError}
          </RetryHint>
        ) : !listing ? null : listing.status === "missing" ? (
          <RetryHint size="sm" onRetry={retryListing}>
            {text.missing}
          </RetryHint>
        ) : (
          <>
            {listing.files.length ? (
              <ul className="min-w-0">
                {listing.files.map((file) => (
                  <li key={file.path} className="flex min-w-0 flex-wrap items-center gap-2 py-1">
                    <span className="mono min-w-0 flex-1 break-all">{file.path}</span>
                    <span className="hint">{text.types[file.type]}</span>
                    <span className="hint">{text.size(file.size)}</span>
                    {file.status && file.status !== "ok" && (
                      <span className="hint">{text.fileProblems[file.status]}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              !listing.truncated && <Hint>{text.empty}</Hint>
            )}
            {listing.skipped > 0 && <Hint>{text.skipped(listing.skipped)}</Hint>}
            {listing.truncated && (
              <Hint>
                {listing.files.length >= MAX_KNOWLEDGE_BASE_FILES
                  ? text.truncated
                  : text.visitLimit}
              </Hint>
            )}
          </>
        ))}
      {error && !confirm && <Hint error>{error}</Hint>}
      <p ref={statusElement} tabIndex={-1} role="status" aria-live="polite" className="hint">
        {status || (folder && !listing && !loadError ? text.loading : "")}
      </p>
      <ConfirmDialog
        open={confirm}
        title={text.removeTitle}
        description={text.removeDescription}
        confirmLabel={text.remove}
        cancelLabel={text.cancel}
        busy={busy}
        error={error}
        onClose={() => {
          setConfirm(false);
          setError(undefined);
        }}
        onConfirm={() => void change(true)}
        onCloseAutoFocus={() => (removeButton.current ?? chooseButton.current)?.focus()}
      />
    </>
  );
}
