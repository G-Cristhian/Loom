import { S } from "../../../src/strings.js";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { Hint, RetryHint } from "../shared";
import { listScheduleRuns } from "../lib/schedule-store";
import { useLoadOnce } from "../lib/use-load-once";

const text = S.schedules.history;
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
  const { value: runs, loading, error, load, loadOnce } = useLoadOnce(() => listScheduleRuns(id));
  return <Card className="panel"><details onToggle={(event) => { if (event.currentTarget.open) loadOnce(); }}>
    <summary className="profile-summary"><h2>{runs?.length ? text.count(runs.length) : text.title}</h2></summary>
    <div className="form profile-disclosure-content">
      {loading && <Hint>{text.loading}</Hint>}
      {error && <RetryHint onRetry={load}>{text.loadError}</RetryHint>}
      {runs?.length === 0 && <Hint>{text.empty}</Hint>}
      {runs?.map((run) => <details key={run.id} className="schedule-run">
        <summary><time dateTime={run.startedAt}>{absolute.format(new Date(run.startedAt))}</time>
          <span className="hint">{relativeRunTime(run.startedAt)}</span>
          <Badge className={statuses[run.status][1]}>{statuses[run.status][0]}</Badge>
          <span className="schedule-run-preview">{run.status === "ran" ? run.response : run.status === "failed" ? run.error : run.reason}</span>
        </summary>
        <div className="form profile-disclosure-content">
          <div><h3>{text.prompt}</h3><pre>{run.prompt}</pre></div>
          {run.status === "ran" && <div><h3>{text.response}</h3><pre>{run.response}</pre></div>}
          {run.status === "failed" && <div><h3>{text.error}</h3><pre>{run.error}</pre></div>}
          {run.status === "skipped" && <div><h3>{text.reason}</h3><pre>{run.reason}</pre></div>}
        </div>
      </details>)}
    </div>
  </details></Card>;
}
