import { useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import type { SessionShareStatus } from "../../../src/sessions/session-share";
import { Button } from "../components/ui/button";
import { request } from "../lib/bridge-request";
import { useShareStatus } from "./use-share-status";

function focusShareTarget() {
  const trigger = document.querySelector<HTMLButtonElement>("[data-session-share-trigger]");
  trigger?.focus();
  if (trigger && document.activeElement === trigger) return;
  const main = document.querySelector<HTMLElement>("main");
  if (main) {
    main.tabIndex = -1;
    main.focus();
  }
}

function ShareBanner({
  status,
  setMessage,
}: {
  status: SessionShareStatus;
  setMessage: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function action(kind: "copy" | "open" | "stop") {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (kind === "copy") {
        await navigator.clipboard.writeText(status.url);
        setMessage(S.share.copied);
      } else if (kind === "open") await request(() => window.loom.links.open(status.url));
      else {
        await request(() => window.loom.share.stop());
        focusShareTarget();
      }
    } catch {
      setMessage(S.share[`${kind}Error`]);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <div
      role="region"
      aria-label={S.share.region}
      className="session-share-banner flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted p-3 text-sm"
    >
      <p className="min-w-0 break-words">
        {S.share.sharing(status.title)} {status.url}
      </p>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("copy")}>
        {S.share.copy}
      </Button>
      {!window.loom?.isWebBrowser && (
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("open")}>
          {S.share.open}
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void action("stop")}>
        {S.share.stop}
      </Button>
    </div>
  );
}

export function SessionShareBanner() {
  const { status, failed } = useShareStatus();
  const [message, setMessage] = useState("");
  const previousUrl = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (previousUrl.current !== status?.url) setMessage(status ? S.share.started : S.share.stopped);
    previousUrl.current = status?.url;
  }, [status]);
  return (
    <>
      {status && <ShareBanner key={status.url} status={status} setMessage={setMessage} />}
      <p role="status" aria-label={S.share.region} aria-live="polite" className="px-3 text-sm">
        {failed ? S.share.statusError : message}
      </p>
    </>
  );
}
