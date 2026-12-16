import { useEffect, useRef, useState } from "react";
import type { GeminiStatus } from "../../../src/bridge";
import { StorageError } from "../../../src/storage-result";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { ConfirmDialog } from "../delete-confirmation";
import { request } from "../lib/bridge-request";
import { Field, Hint } from "../shared";

const text = S.settings.geminiKey;

export function GeminiConnection() {
  const [status, setStatus] = useState<GeminiStatus>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [removeError, setRemoveError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void request(() => window.loom.gemini.status())
      .then((result) => { if (!cancelled) setStatus(result); })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [retry]);

  async function run(action: "save" | "remove" | "open") {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(undefined); setInvalid(false); setRemoveError(undefined);
    try {
      if (action === "save") {
        await request(() => window.loom.gemini.save(value));
        setValue("");
        setStatus({ keychainAvailable: true, connected: true });
      } else if (action === "remove") {
        await request(() => window.loom.gemini.remove());
        setStatus((current) => current && { ...current, connected: false });
        setConfirm(false);
      } else {
        await request(() => window.loom.gemini.openKeyPage());
      }
    } catch (failure) {
      if (action === "save" && failure instanceof StorageError && failure.code === "invalid") setInvalid(true);
      else if (action === "remove") setRemoveError(text.removeError);
      else setError(action === "save" ? text.storageError : text.keyPageError);
    } finally { pending.current = false; setBusy(false); }
  }

  if (!status) return <>
    {loadError ? <Hint error>{text.loadError}</Hint> : <p role="status" aria-live="polite">{text.loading}</p>}
    {loadError && <Button type="button" className="self-start" onClick={() => setRetry((current) => current + 1)}>{text.retry}</Button>}
  </>;

  const disabled = busy || !status.keychainAvailable;
  return <>
    <p role="status" aria-live="polite">{status.connected ? text.connected : text.disconnected}</p>
    {!status.keychainAvailable && <Hint>{text.unavailable}</Hint>}
    {status.connected
      ? <Button type="button" variant="outline" className="self-start" disabled={busy} onClick={() => {
        setRemoveError(undefined); setConfirm(true);
      }}>{text.remove}</Button>
      : <>
        <Field label={text.label} hint={text.hint} error={invalid ? text.invalid : undefined}>
          <Input type="password" autoComplete="off" spellCheck={false} value={value} disabled={disabled}
            onChange={(event) => { setValue(event.target.value); setInvalid(false); }} />
        </Field>
        <Button type="button" className="self-start" disabled={disabled || !value.trim()} onClick={() => void run("save")}>{text.save}</Button>
        <a href="https://aistudio.google.com" className="self-start underline" aria-disabled={busy} onClick={(event) => {
          event.preventDefault(); void run("open");
        }}>{text.keyPage}</a>
      </>}
    {error && <Hint error>{error}</Hint>}
    {!confirm && removeError && <Hint error>{removeError}</Hint>}
    <ConfirmDialog open={confirm} title={text.removeTitle} description={text.removeDescription}
      confirmLabel={text.remove} cancelLabel={text.cancel} busy={busy} error={removeError}
      onClose={() => setConfirm(false)} onConfirm={() => void run("remove")} />
  </>;
}
