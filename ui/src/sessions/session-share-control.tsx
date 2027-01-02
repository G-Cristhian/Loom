import { useId, useRef, useState } from "react";
import { S } from "../../../src/strings";
import type { Session } from "../../../src/sessions/session";
import { MAX_EXPORT_BYTES } from "../../../src/sessions/session-export";
import { validSharePort } from "../../../src/sessions/session-share";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { request } from "../lib/bridge-request";
import { useShareStatus } from "./use-share-status";

const text = S.sessions.share;
function ShareOptions({
  session,
  disabled,
  onShared,
}: {
  session: Session;
  disabled: boolean;
  onShared: () => void;
}) {
  const { status, failed } = useShareStatus();
  const [port, setPort] = useState("8765");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const portField = useRef<HTMLInputElement>(null);
  const portId = useId();
  const errorId = useId();
  async function perform(link: boolean) {
    if (disabled || pending.current) return;
    setError("");
    setSaved("");
    const selectedPort = Number(port);
    if (link && !validSharePort(selectedPort)) {
      setError(text.invalidPort);
      portField.current?.focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      const content = (await import("./session-export-html")).sharedSessionHtml(session);
      if (new Blob([content]).size > MAX_EXPORT_BYTES) {
        if (link) {
          setError(text.tooLarge);
          portField.current?.focus();
        } else setSaved(S.sessions.export.tooLarge);
        return;
      }
      if (link) {
        const result = await request(() =>
          window.loom.share.start({ sessionId: session.id, content, port: selectedPort }),
        );
        if ("error" in result) {
          setError(text[result.error](selectedPort));
          portField.current?.focus();
        } else onShared();
      } else {
        const result = await request(() =>
          window.loom.sessions.export({ sessionId: session.id, format: "html", content }),
        );
        if (!result.canceled) setSaved(text.saved);
      }
    } catch {
      if (link) {
        setError(text.startFailed(selectedPort));
        portField.current?.focus();
      } else setSaved(S.sessions.export.error);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const replacing = status && status.sessionId !== session.id;
  const restarting = status?.sessionId === session.id;
  return (
    <>
      <section className="grid gap-2">
        <h3 className="font-semibold">{text.file}</h3>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || busy}
          onClick={() => void perform(false)}
        >
          {text.save}
        </Button>
        <p role="status" aria-live="polite" className="text-sm">
          {saved}
        </p>
      </section>
      <form
        noValidate
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void perform(true);
        }}
      >
        <h3 className="font-semibold">{text.link}</h3>
        <DialogDescription>{text.hint}</DialogDescription>
        <label htmlFor={portId}>{text.port}</label>
        <input
          ref={portField}
          id={portId}
          type="number"
          inputMode="numeric"
          min={1024}
          max={65535}
          step={1}
          className="rounded-md border bg-background px-3 py-2"
          value={port}
          aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setPort(event.target.value)}
        />
        <p id={errorId} role="status" aria-live="polite" className="text-sm text-destructive">
          {error}
        </p>
        {replacing && <p className="text-sm">{text.current(status.title)}</p>}
        {restarting && <p className="text-sm">{S.share.alreadyShared}</p>}
        {failed && <p role="status">{S.share.statusError}</p>}
        <Button type="submit" disabled={disabled || busy}>
          {restarting ? S.share.restart : replacing ? text.replace : text.start}
        </Button>
      </form>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {text.cancel}
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

export function SessionShareControl({
  session,
  disabled,
}: {
  session: Session;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const unavailable = disabled || !session.messages.some((message) => message.role === "agent");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        ref={trigger}
        data-session-share-trigger
        size="sm"
        variant="outline"
        disabled={unavailable}
        onClick={() => setOpen(true)}
      >
        {text.label}
      </Button>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
        </DialogHeader>
        {open && (
          <ShareOptions session={session} disabled={unavailable} onShared={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}
