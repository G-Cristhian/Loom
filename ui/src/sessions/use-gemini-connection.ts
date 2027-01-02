import { useEffect, useState } from "react";
import type { SessionErrorCode } from "../../../src/sessions/session";
import { request } from "../lib/bridge-request";

export function useGeminiConnection(enabled: boolean, turnError?: SessionErrorCode) {
  const [status, setStatus] = useState<{ error?: SessionErrorCode }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setStatus(undefined);
    if (enabled)
      void request(() => window.loom.gemini.status())
        .then((value) => {
          if (!cancelled)
            setStatus(value.keychainAvailable && value.connected ? {} : { error: "notConnected" });
        })
        .catch(() => {
          if (!cancelled) setStatus({ error: "failed" });
        });
    return () => {
      cancelled = true;
    };
  }, [enabled, turnError, retry]);
  return {
    checking: enabled && !status,
    error: enabled ? status?.error : undefined,
    retry: () => setRetry((value) => value + 1),
  };
}
