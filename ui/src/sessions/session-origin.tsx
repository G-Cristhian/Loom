import { useEffect, useState } from "react";
import type { Session } from "../../../src/sessions/session";
import { StorageError } from "../../../src/storage-result";
import { S } from "../../../src/strings";
import { sessionPath } from "../lib/hash-router";
import { getSession } from "../lib/session-store";
import { RetryHint } from "../shared";

export function SessionOrigin({ previous }: { previous: NonNullable<Session["continuedFrom"]> }) {
  const [state, setState] = useState<"loading" | "present" | "unavailable" | "error">("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState("loading");
    void getSession(previous.sessionId)
      .then(() => {
        if (!cancelled) setState("present");
      })
      .catch((error) => {
        if (!cancelled)
          setState(
            error instanceof StorageError && error.code === "invalid" ? "unavailable" : "error",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [previous.sessionId, retry]);
  return (
    <div className="px-6 py-2 text-sm text-muted-foreground">
      <p>
        {S.sessions.continue.continuedFrom}{" "}
        {state === "present" ? (
          <a className="underline" href={sessionPath(previous.sessionId)}>
            {previous.title}
          </a>
        ) : (
          previous.title
        )}
        {state === "unavailable" && <> {S.sessions.continue.unavailable}</>}
      </p>
      {state === "error" && (
        <RetryHint onRetry={() => setRetry((value) => value + 1)}>
          {S.sessions.continue.loadError}
        </RetryHint>
      )}
    </div>
  );
}
