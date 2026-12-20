import { useEffect, useState } from "react";
import { S } from "../../../src/strings";
import type { SessionSearchResponse } from "../../../src/sessions/session-search";
import { onSessionEvent, searchSessions } from "../lib/session-store";

export function useSessionSearch(input: string) {
  const query = input.trim();
  const active = query.length >= 2;
  const [revision, setRevision] = useState(0);
  const [finished, setFinished] = useState<{ query: string; revision: number; response?: SessionSearchResponse; error?: true }>();
  const [announcement, setAnnouncement] = useState<{ text: string; key: string }>();
  useEffect(() => {
    setFinished(undefined);
    if (!active) { setAnnouncement(undefined); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchSessions(query).then((response) => {
        if (cancelled) return;
        setFinished({ query, revision, response });
        setAnnouncement({ text: S.sessions.search.count(response.results.length, response.more), key: `${query}:${revision}` });
      }).catch(() => {
        if (cancelled) return;
        setFinished({ query, revision, error: true });
        setAnnouncement(undefined);
      });
    }, 150);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active, query, revision]);
  useEffect(() => {
    if (!active) return;
    return onSessionEvent((event) => {
      if (event.type === "started" || event.type === "done") setRevision((value) => value + 1);
    });
  }, [active]);
  const current = active && finished?.query === query && finished.revision === revision ? finished : undefined;
  return { active, query, response: current?.response, error: current?.error, loading: active && !current, announcement,
    retry: () => setRevision((value) => value + 1) };
}
