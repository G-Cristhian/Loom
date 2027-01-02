import { useEffect, useState } from "react";
import { S } from "../../../src/strings";
import type { SessionSearchResponse } from "../../../src/sessions/session-search";
import { onSessionEvent, searchSessions } from "../lib/session-store";

export function useSessionSearch(input: string) {
  const query = input.trim();
  const active = query.length >= 2;
  const [revision, setRevision] = useState(0);
  const [finished, setFinished] = useState<{
    query: string;
    revision: number;
    response?: SessionSearchResponse;
    error?: true;
  }>();
  const [announcement, setAnnouncement] = useState<{ text: string; key: string }>();
  useEffect(() => {
    if (!active) {
      setAnnouncement(undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchSessions(query)
        .then((response) => {
          if (cancelled) return;
          setFinished({ query, revision, response });
          const key = JSON.stringify([query, response.results.length, response.more]);
          setAnnouncement((previous) =>
            previous?.key === key
              ? previous
              : { text: S.sessions.search.count(response.results.length, response.more), key },
          );
        })
        .catch(() => {
          if (cancelled) return;
          setFinished({ query, revision, error: true });
          setAnnouncement(undefined);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, query, revision]);
  useEffect(() => {
    if (!active) return;
    return onSessionEvent((event) => {
      if (event.type === "started" || event.type === "done" || event.type === "error")
        setRevision((value) => value + 1);
    });
  }, [active]);
  const stale = finished?.query !== query || finished.revision !== revision;
  return {
    active,
    query: finished?.query ?? query,
    response: finished?.response,
    error: finished?.error,
    stale,
    loading: active && !finished,
    announcement,
    retry: () => setRevision((value) => value + 1),
  };
}
