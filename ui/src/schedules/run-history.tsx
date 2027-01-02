import { GuardrailNote } from "../guardrails/guardrail-note";
import { useEffect, useState, type ReactNode } from "react";
import type { ScheduleRun } from "../../../src/schedules/schedule.js";
import { pathName } from "../../../src/schedules/watch-pattern.js";
import { sessionPath } from "../lib/hash-router";
import { S } from "../../../src/strings.js";
import { Badge } from "../components/ui/badge";
import { Hint, ProfileCard, RetryHint } from "../shared";
import { listScheduleRuns, onScheduleRunsChanged } from "../lib/schedule-store";

const text = S.schedules.history;
const RUN_PREVIEW_MAX_LENGTH = 160;
const statuses = {
  held: {
    label: text.status.held,
    className: "text-amber-700 dark:text-amber-400",
    field: "response",
    heading: text.response,
  },
  ran: {
    label: text.status.ran,
    className: "text-green-700 dark:text-green-400",
    field: "response",
    heading: text.response,
  },
  skipped: {
    label: text.status.skipped,
    className: "text-amber-700 dark:text-amber-400",
    field: "reason",
    heading: text.reason,
  },
  failed: {
    label: text.status.failed,
    className: "text-destructive",
    field: "error",
    heading: text.error,
  },
} as const;
function runPreview(run: ScheduleRun): string {
  const result = run[statuses[run.status].field];
  const preview = (result ?? "").replace(/\s+/g, " ").trim();
  const points = Array.from(preview);
  return points.length > RUN_PREVIEW_MAX_LENGTH
    ? points.slice(0, RUN_PREVIEW_MAX_LENGTH).join("") + "..."
    : preview;
}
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

export function RunHistoryRow({
  startedAt,
  summary,
  children,
  contentClassName = "profile-disclosure-content",
}: {
  startedAt: string;
  summary: ReactNode;
  children: ReactNode;
  contentClassName?: string;
}) {
  return (
    <details className="schedule-run">
      <summary className="disclosure-chevron">
        <time dateTime={startedAt}>{absolute.format(new Date(startedAt))}</time>
        <span className="hint">{relativeRunTime(startedAt)}</span>
        {summary}
      </summary>
      <div className={contentClassName}>{children}</div>
    </details>
  );
}

export function RunHistory({ id }: { id: string }) {
  const [runs, setRuns] = useState<ScheduleRun[]>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const load = () => setRevision((value) => value + 1);
  useEffect(
    () =>
      onScheduleRunsChanged((changed) => {
        if (changed === id) load();
      }),
    [id],
  );
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    void listScheduleRuns(id)
      .then((saved) => {
        if (!cancelled) setRuns(saved);
      })
      .catch(() => {
        if (!cancelled) {
          setRuns(undefined);
          setError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, revision]);
  return (
    <ProfileCard title={runs ? text.count(runs.length) : text.title}>
      <div className="form">
        {loading && runs === undefined && <Hint>{text.loading}</Hint>}
        {error && <RetryHint onRetry={load}>{text.loadError}</RetryHint>}
        {runs?.length === 0 && <Hint>{text.empty}</Hint>}
        {runs?.map((run) => {
          const preview = runPreview(run);
          const status = statuses[run.status];
          return (
            <RunHistoryRow
              key={run.id}
              startedAt={run.startedAt}
              contentClassName="form profile-disclosure-content"
              summary={
                <>
                  <Badge className={status.className}>{status.label}</Badge>
                  {run.guardrail && !run.guardrail.held && (
                    <Badge>
                      {run.guardrail.rules.length
                        ? S.guardrails.flaggedStatus
                        : S.sessions.trace.guardrailOutcomes.blocked}
                    </Badge>
                  )}
                  {run.trigger === "manual" && (
                    <Badge className="border border-border bg-transparent text-muted-foreground">
                      {text.manual}
                    </Badge>
                  )}
                  {run.file && (
                    <span className="break-all" title={run.file}>
                      {pathName(run.file)}
                    </span>
                  )}
                  <span className="schedule-run-preview">{preview}</span>
                  {run.outputError && (
                    <span className="hint w-full break-words">{run.outputError}</span>
                  )}
                  {run.webhookError && (
                    <span className="hint w-full break-words">
                      {text.webhookError(run.webhookError)}
                    </span>
                  )}
                </>
              }
            >
              {run.outputError && (
                <div>
                  <h3>{text.outputError}</h3>
                  <Hint>{run.outputError}</Hint>
                </div>
              )}
              {run.webhookError && (
                <div>
                  <h3>{text.webhookError()}</h3>
                  <Hint>{run.webhookError}</Hint>
                </div>
              )}
              {run.guardrail && <GuardrailNote guardrail={run.guardrail} />}
              {run.sessionId && <a href={sessionPath(run.sessionId)}>{text.openSession}</a>}
              <div>
                <h3>{text.prompt}</h3>
                <pre>{run.prompt}</pre>
              </div>
              <div>
                <h3>{status.heading}</h3>
                <pre>{run[status.field]}</pre>
              </div>
            </RunHistoryRow>
          );
        })}
      </div>
    </ProfileCard>
  );
}
