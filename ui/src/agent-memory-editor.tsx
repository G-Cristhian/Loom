import { useEffect, useId, useRef, useState } from "react";
import { fitMemoryPrompt, MAX_AGENT_MEMORY } from "../../src/agents/agent-memory";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Textarea } from "./components/ui/textarea";
import { ConfirmDialog } from "./delete-confirmation";
import { readMemory, saveMemory } from "./lib/agent-store";
import { Field, Hint, RetryHint } from "./shared";

export function AgentMemoryEditor({
  id,
  onDirtyChange,
}: {
  id: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState("");
  const [overLimit, setOverLimit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const countId = useId();
  const clearButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    void readMemory(id)
      .then((memory) => {
        if (cancelled) return;
        setText(memory.text);
        setSaved(memory.text);
        setOverLimit(memory.overLimit);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, retry]);
  const tooLong = text.length > MAX_AGENT_MEMORY;
  useEffect(() => {
    onDirtyChange?.(text !== saved);
  }, [text, saved, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const truncated = fitMemoryPrompt(
    text,
    "",
    navigator.platform.startsWith("Win") ? "win32" : "other",
  ).truncated;
  async function save(clear = false) {
    if (saving || (!clear && tooLong)) return;
    setSaving(true);
    setSaveError(false);
    setStatus("");
    const value = clear ? "" : text;
    try {
      await saveMemory(id, value);
      setSaved(value);
      setText(value);
      setOverLimit(false);
      setStatus(S.memory.saved);
      setConfirm(false);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }
  if (loading) return <Hint>{S.memory.loading}</Hint>;
  if (loadError)
    return (
      <RetryHint onRetry={() => setRetry((value) => value + 1)}>{S.memory.loadError}</RetryHint>
    );
  return (
    <>
      <Field label={S.memory.editor}>
        <Textarea
          rows={10}
          value={text}
          disabled={saving}
          aria-describedby={countId}
          onChange={(event) => {
            setText(event.target.value);
            setStatus("");
            setSaveError(false);
          }}
        />
      </Field>
      <Hint id={countId}>{S.memory.count(text.length, MAX_AGENT_MEMORY)}</Hint>
      {overLimit && <Hint>{S.memory.overLimit(MAX_AGENT_MEMORY)}</Hint>}
      {truncated && <Hint>{S.memory.promptTruncated}</Hint>}
      <div className="button-row">
        <Button
          disabled={saving || (text === saved && !overLimit) || tooLong}
          aria-busy={saving}
          onClick={() => void save()}
        >
          {saving ? S.memory.saving : S.memory.save}
        </Button>
        <Button
          ref={clearButton}
          variant="outline"
          disabled={saving}
          onClick={() => {
            setSaveError(false);
            setConfirm(true);
          }}
        >
          {S.memory.clear}
        </Button>
      </div>
      <p role="status" aria-live="polite">
        {status}
      </p>
      {saveError && !confirm && (
        <RetryHint onRetry={() => void save()}>{S.memory.saveError}</RetryHint>
      )}
      <ConfirmDialog
        open={confirm}
        title={S.memory.clearTitle}
        description={S.memory.clearDescription}
        confirmLabel={S.memory.clear}
        cancelLabel={S.builder.cancel}
        busy={saving}
        error={saveError ? S.memory.saveError : null}
        onClose={() => {
          setConfirm(false);
          setSaveError(false);
        }}
        onConfirm={() => void save(true)}
        onCloseAutoFocus={() => clearButton.current?.focus()}
      />
    </>
  );
}
