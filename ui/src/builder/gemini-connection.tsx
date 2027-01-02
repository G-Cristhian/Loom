import { useEffect, useRef, useState } from "react";
import { GEMINI_KEY_URL, type GeminiStatus } from "../../../src/gemini-bridge";
import { StorageError } from "../../../src/storage-result";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { ConfirmDialog } from "../delete-confirmation";
import { request } from "../lib/bridge-request";
import { Field, Hint, RetryHint } from "../shared";

const text = S.settings.geminiKey;

export function GeminiConnection() {
  const [status, setStatus] = useState<GeminiStatus>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [failed, setFailed] = useState<"invalid" | "save" | "remove">();
  const [keyPageError, setKeyPageError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusStatus = useRef(false);

  useEffect(() => {
    if (focusStatus.current) {
      statusLine.current?.focus();
      focusStatus.current = false;
    }
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void request(() => window.loom.gemini.status())
      .then((result) => {
        if (!cancelled) setStatus(result);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [retry]);

  async function run(action: "save" | "remove") {
    if (pending.current) return;
    if (action === "save" && (!status?.keychainAvailable || !value.trim())) return;
    pending.current = true;
    setBusy(true);
    setFailed(undefined);
    try {
      if (action === "save") {
        await request(() => window.loom.gemini.save(value));
        setValue("");
        focusStatus.current = true;
        setStatus({ keychainAvailable: true, connected: true });
      } else {
        await request(() => window.loom.gemini.remove());
        focusStatus.current = true;
        setStatus((current) => current && { ...current, connected: false });
        setConfirm(false);
      }
    } catch (failure) {
      setFailed(
        action === "save" && failure instanceof StorageError && failure.code === "invalid"
          ? "invalid"
          : action,
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!status)
    return (
      <>
        {loadError ? (
          <RetryHint onRetry={() => setRetry((current) => current + 1)}>{text.loadError}</RetryHint>
        ) : (
          <p role="status" aria-live="polite">
            {text.loading}
          </p>
        )}
      </>
    );

  const disabled = busy || !status.keychainAvailable || !!window.loom?.isWebBrowser;
  const removeError = failed === "remove" ? text.removeError : undefined;
  return (
    <>
      <p ref={statusLine} tabIndex={-1} role="status" aria-live="polite">
        {status.connected ? text.connected : text.disconnected}
      </p>
      {status.connected ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={busy || window.loom?.isWebBrowser}
          onClick={() => {
            setFailed(undefined);
            setConfirm(true);
          }}
        >
          {text.remove}
        </Button>
      ) : (
        <>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault();
              void run("save");
            }}
          >
            <Field
              label={text.label}
              hint={status.keychainAvailable ? text.hint : text.unavailable}
              error={failed === "invalid" ? text.invalid : undefined}
            >
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={value}
                disabled={disabled}
                onChange={(event) => {
                  setValue(event.target.value);
                  if (failed === "invalid") setFailed(undefined);
                }}
              />
            </Field>
            <Button type="submit" className="self-start" disabled={disabled || !value.trim()}>
              {text.save}
            </Button>
          </form>
          <a
            href={GEMINI_KEY_URL}
            className="self-start underline"
            aria-disabled={busy}
            onClick={(event) => {
              event.preventDefault();
              if (busy) return;
              setKeyPageError(false);
              void request(() => window.loom.gemini.openKeyPage()).catch(() =>
                setKeyPageError(true),
              );
            }}
          >
            {text.keyPage}
          </a>
        </>
      )}
      {failed === "save" && <Hint error>{text.storageError}</Hint>}
      {keyPageError && <Hint error>{text.keyPageError}</Hint>}
      {!confirm && removeError && <Hint error>{removeError}</Hint>}
      <ConfirmDialog
        open={confirm}
        title={text.removeTitle}
        description={text.removeDescription}
        confirmLabel={text.remove}
        cancelLabel={text.cancel}
        busy={busy}
        error={removeError}
        onClose={() => setConfirm(false)}
        onConfirm={() => void run("remove")}
      />
    </>
  );
}
