import { traceStepLabel } from "../../../src/sessions/session-trace";
import { useEffect, useState } from "react";
import { Bot, Search, Wrench, ChevronRight, Users, Scale, ShieldCheck } from "lucide-react";
import { S } from "../../../src/strings";
import {
  traceSummary,
  traceEndText,
  type SessionTrace,
  type TraceStep,
} from "../../../src/sessions/session-trace";
import { countFormat, formatDuration } from "../usage/usage-format";
import { sessionPath } from "../lib/hash-router";
import { request } from "../lib/bridge-request";
import { Button } from "../components/ui/button";

const t = S.sessions.trace;
const STEP_ICONS: Record<TraceStep["kind"], typeof Bot> = {
  model: Bot,
  notice: Bot,
  tool: Wrench,
  knowledge: Search,
  helper: Users,
  judge: Scale,
  guardrail: ShieldCheck,
};
function duration(step: TraceStep) {
  return step.durationMs === undefined ? "—" : formatDuration(step.durationMs);
}
function tokens(step: TraceStep) {
  return step.tokensIn === undefined || step.tokensOut === undefined
    ? "—"
    : t.tokenCount(step.tokensIn + step.tokensOut);
}
function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="trace-detail">
      <strong>{label}</strong>
      <pre>{value}</pre>
    </div>
  );
}
export function TraceTimeline({
  trace,
  running = false,
  now,
}: {
  trace: SessionTrace | null;
  running?: boolean;
  now?: number;
}) {
  if (!trace) return <p className="trace-empty">{t.empty}</p>;
  const summary = traceSummary(trace, now);
  return (
    <div className="trace-view">
      <div className="trace-summary">
        <div>
          <span>{t.duration}</span>
          <strong>{formatDuration(summary.durationMs)}</strong>
        </div>
        <div>
          <span>{t.tokens}</span>
          <strong>{summary.tokens === undefined ? "—" : countFormat.format(summary.tokens)}</strong>
        </div>
        <div>
          <span>{t.steps}</span>
          <strong>{countFormat.format(summary.steps)}</strong>
        </div>
        <div>
          <span>{running ? t.status : t.ended}</span>
          <strong>{running ? t.running : traceEndText(trace.end)}</strong>
        </div>
      </div>
      {trace.truncated && <p>{t.truncated}</p>}
      <div className="trace-steps">
        {trace.steps.map((step, index) => {
          const Icon = STEP_ICONS[step.kind];
          const label = traceStepLabel(step);
          return (
            <details className="trace-step" key={index}>
              <summary>
                <ChevronRight className="trace-chevron" size={18} aria-hidden="true" />
                <Icon size={18} aria-hidden="true" />
                <strong>{label}</strong>
                <span>
                  {summary.stepDurations[index] === undefined
                    ? duration(step)
                    : formatDuration(summary.stepDurations[index])}
                </span>
                <span>{tokens(step)}</span>
              </summary>
              <div className="trace-content">
                <p>
                  {t.started}: {new Date(step.startedAt).toLocaleString()}
                  {step.endedAt && (
                    <>
                      {" "}
                      · {t.finishedAt}: {new Date(step.endedAt).toLocaleString()}
                    </>
                  )}
                </p>
                {step.kind === "helper" && (
                  <>
                    <p>{S.helpers.statuses[step.status]}</p>
                    <Detail label={S.helpers.task} value={step.task} />
                    {step.childSessionId && (
                      <Button asChild variant="ghost" size="xs">
                        <a href={sessionPath(step.childSessionId)}>{S.helpers.open}</a>
                      </Button>
                    )}
                  </>
                )}
                {step.kind === "tool" && (
                  <>
                    <Detail label={t.input} value={step.input} />
                    <Detail label={t.output} value={step.output} />
                  </>
                )}
                {step.kind === "knowledge" && (
                  <>
                    <p>{t.statuses[step.status]}</p>
                    <Detail label={t.query} value={step.query} />
                    {!!step.alreadyInConversation && (
                      <p>{t.alreadyInConversation(step.alreadyInConversation)}</p>
                    )}
                    {step.passages.map((passage, i) => (
                      <Detail key={i} label={passage.source} value={passage.snippet} />
                    ))}
                  </>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}
export function SessionTraceView({ sessionId, running }: { sessionId: string; running: boolean }) {
  return <LiveSessionTrace key={sessionId} sessionId={sessionId} running={running} />;
}
function LiveSessionTrace({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [snapshot, setSnapshot] = useState<{ trace: SessionTrace | null; live: boolean }>({
    trace: null,
    live: running,
  });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let current = true,
      requestId = 0;
    const reload = () => {
      const id = ++requestId;
      void request(() => window.loom.sessions.trace(sessionId))
        .then((trace) => {
          if (current && id === requestId) setSnapshot({ trace, live: running });
        })
        .catch(() => {});
    };
    reload();
    let timer: ReturnType<typeof setInterval> | undefined;
    if (running) {
      setSnapshot((previous) => ({ ...previous, live: true }));
      setNow(Date.now());
      let ticks = 0;
      timer = setInterval(() => {
        setNow(Date.now());
        if (++ticks % 2 === 0) reload();
      }, 1000);
    }
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [sessionId, running]);
  const live = running || snapshot.live;
  return <TraceTimeline trace={snapshot.trace} running={live} now={live ? now : undefined} />;
}
