import { useCallback, useEffect, useState } from "react";
import type { HeldItem } from "../../../src/guardrails/held-store";
import { request } from "../lib/bridge-request";

export function useHeldItems() {
  const [items, setItems] = useState<HeldItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const onRouteChange = () => {
      if (window.location.hash === "#/review") reload();
    };
    window.addEventListener("hashchange", onRouteChange);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener("hashchange", onRouteChange);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  useEffect(() => {
    let active = true;
    const bridge = window.loom.guardrails;
    if (!bridge) {
      setLoading(false);
      return;
    }
    const unsubscribe = bridge.onHeldChanged?.(reload);
    void request(() => bridge.listHeld())
      .then((value) => {
        if (active) {
          setItems(value);
          setError(false);
        }
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [revision, reload]);
  return { items, loading, error, reload };
}
