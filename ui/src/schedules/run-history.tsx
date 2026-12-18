import { useEffect, useState } from "react";
import type { ScheduleRun } from "../../../src/schedules/schedule.js";
import { sessionPath } from "../lib/hash-router";
import { S } from "../../../src/strings.js";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { Hint, RetryHint } from "../shared";
import { listScheduleRuns, onScheduleRunsChanged } from "../lib/schedule-store";

const text = S.schedules.history;
const RUN_PREVIEW_MAX_LENGTH = 160;
function runPreview(run: ScheduleRun): string {
  const result = run.status === "ran" ? run.response : run.status === "failed" ? run.error : run.reason;
  const preview = (result ?? "").replace(/\s+/g, " ").trim();
  return preview.length > RUN_PREVIEW_MAX_LENGTH ? preview.slice(0, RUN_PREVIEW_MAX_LENGTH) + "..." : preview;
}
const statuses = {
  ran: [text.status.ran, "text-green-700 dark:text-green-400"],
  skipped: [text.status.skipped, "text-amber-700 dark:text-amber-400"],
  failed: [text.status.failed, "text-destructive"],
} as const;
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function relativeRunTime(startedAt: string, now = Date.now()): string {
  const seconds = (now - Date.parse(startedAt)) / 1000;
  const minutes = Math.floor(Math.abs(seconds) / 60);
  if (minutes < 1) return text.justNow;
  const future = seconds < 0;
  if (minutes < 60) return (future ? text.inMinutes : text.minutesAgo)(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return (future ? text.inHours : text.hoursAgo)(hours);
  return (future ? text.inDays : text.daysAgo)(Math.floor(hours / 24));
}

export function RunHistory({ id }: { id: string }) {
  const [runs, setRuns] = useState<ScheduleRun[]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const load = () => setRevision((value) => value + 1);
  useEffect(() => onScheduleRunsChanged((changed) => { if (changed === id) load(); }), [id]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(false);
    void listScheduleRuns(id).then((saved) => { if (!cancelled) setRuns(saved); })
      .catch(() => { if (!cancelled) setError(true); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id, revision]);
  return <Card className="panel">
    <h2>{runs ? text.count(runs.length) : text.title}</h2>
    <div className="form">
      {loading && <Hint>{text.loading}</Hint>}
      {error && <RetryHint onRetry={load}>{text.loadError}</RetryHint>}
      {runs?.length === 0 && <Hint>{text.empty}</Hint>}
      {runs?.map((run) => {
        const preview = runPreview(run);
        const noResponse = run.status === "ran" && !preview;
        return <details key={run.id} className="schedule-run">
          <summary><time dateTime={run.startedAt}>{absolute.format(new Date(run.startedAt))}</time>
            <span className="hint">{relativeRunTime(run.startedAt)}</span>
            <Badge className={statuses[run.status][1]}>{statuses[run.status][0]}</Badge>
            <span className={`schedule-run-preview${noResponse ? " hint" : ""}`}>{noResponse ? text.noResponse : preview}</span>
          </summary>
          <div className="form profile-disclosure-content">
            {run.sessionId && <a href={sessionPath(run.sessionId)}>{text.openSession}</a>}
            <div><h3>{text.prompt}</h3><pre>{run.prompt}</pre></div>
            {run.status === "ran" && <div><h3>{text.response}</h3><pre>{run.response}</pre></div>}
            {run.status === "failed" && <div><h3>{text.error}</h3><pre>{run.error}</pre></div>}
            {run.status === "skipped" && <div><h3>{text.reason}</h3><pre>{run.reason}</pre></div>}
          </div>
        </details>;
      })}
    </div>
  </Card>;
}
