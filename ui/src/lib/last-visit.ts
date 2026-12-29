import { useEffect, useRef, useState } from "react";
import { VISIT_KEY } from "./storage-keys";

/** Being away this long starts a new visit; shorter breaks and restarts continue the current one. */
const AWAY_MS = 30 * 60_000;
const SAVE_EVERY_MS = 60_000;
/** Times in milliseconds: when the previous visit ended, when this one started and the latest activity. */
export interface Visit { since?: number; started: number; seen: number }

export function nextVisit(previous: Visit | undefined, now: number): Visit {
  if (!previous) return { started: now, seen: now };
  return now - previous.seen >= AWAY_MS ? { since: previous.seen, started: now, seen: now } : { ...previous, seen: now };
}

function savedVisit(): Visit | undefined {
  try {
    const { since, started, seen } = JSON.parse(localStorage.getItem(VISIT_KEY) ?? "null") ?? {};
    if (!Number.isFinite(started) || !Number.isFinite(seen)) return;
    return { started, seen, ...(Number.isFinite(since) ? { since } : {}) };
  } catch { return; }
}

/** Follows activity on every page, so time spent away with Loom still open counts too. */
export function useVisit(): Visit {
  const [visit, setVisit] = useState(() => nextVisit(savedVisit(), Date.now()));
  const latest = useRef(visit);
  useEffect(() => {
    const save = () => { try { localStorage.setItem(VISIT_KEY, JSON.stringify(latest.current)); } catch { /* Keep the visit for this run. */ } };
    const active = () => {
      const now = Date.now();
      const previous = latest.current;
      if (Math.abs(now - previous.seen) < SAVE_EVERY_MS) return;
      latest.current = nextVisit(previous, now);
      save();
      if (latest.current.started !== previous.started) setVisit(latest.current);
    };
    save();
    const events = ["pointermove", "pointerdown", "keydown", "focus"] as const;
    events.forEach((name) => window.addEventListener(name, active));
    return () => events.forEach((name) => window.removeEventListener(name, active));
  }, []);
  return visit;
}
