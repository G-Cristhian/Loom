import { useEffect, useState } from "react";
import type { SessionShareStatus } from "../../../src/sessions/session-share";
import { request } from "../lib/bridge-request";

export function useShareStatus() {
  const [status, setStatus] = useState<SessionShareStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let changed = false;
    const unsubscribe = window.loom.share.onChanged((next) => {
      changed = true;
      if (alive) {
        setStatus(next);
        setFailed(false);
      }
    });
    void request(() => window.loom.share.status())
      .then((initial) => {
        if (alive && !changed) setStatus(initial);
      })
      .catch(() => {
        if (alive && !changed) setFailed(true);
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return { status, failed };
}
