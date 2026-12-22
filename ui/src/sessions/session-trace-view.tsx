import { traceStepLabel } from "../../../src/sessions/session-trace";
import { useEffect, useState } from "react";
import { Bot, Search, Wrench, ChevronRight } from "lucide-react";
import { S } from "../../../src/strings";
import { traceSummary, traceEndText, type SessionTrace, type TraceStep } from "../../../src/sessions/session-trace";
import { countFormat, formatDuration } from "../usage/usage-format";
import { sessionPath } from "../lib/hash-router";
import { request } from "../lib/bridge-request";

const t = S.sessions.trace;
function duration(step: TraceStep) { return step.durationMs === undefined ? "—" : formatDuration(step.durationMs); }
function tokens(step: TraceStep) { return step.tokensIn === undefined || step.tokensOut === undefined ? "—" : t.tokenCount(step.tokensIn + step.tokensOut); }
function Detail({ label, value }: { label: string; value: string }) {
  return <div className="trace-detail"><strong>{label}</strong><pre>{value}</pre></div>;
}
export function TraceTimeline({ trace }: { trace: SessionTrace | null }) {
  if (!trace) return <p className="trace-empty">{t.empty}</p>;
  const summary = traceSummary(trace);
  return <div className="trace-view">
    <div className="trace-summary">
      <div><span>{t.duration}</span><strong>{formatDuration(summary.durationMs)}</strong></div>
      <div><span>{t.tokens}</span><strong>{summary.tokens === undefined ? "—" : countFormat.format(summary.tokens)}</strong></div>
      <div><span>{t.steps}</span><strong>{countFormat.format(summary.steps)}</strong></div>
      <div><span>{t.ended}</span><strong>{traceEndText(trace.end)}</strong></div>
    </div>
    {trace.truncated && <p>{t.truncated}</p>}
    <div className="trace-steps">{trace.steps.map((step, index) => {
      const Icon = step.kind === "model" ? Bot : step.kind === "tool" ? Wrench : Search;
      const label = traceStepLabel(step);
      return <details className="trace-step" key={index}><summary><ChevronRight className="trace-chevron" size={18} aria-hidden="true" /><Icon size={18} aria-hidden="true" /><strong>{label}</strong><span>{duration(step)}</span><span>{tokens(step)}</span></summary>
        <div className="trace-content"><p>{t.started}: {new Date(step.startedAt).toLocaleString()}{step.endedAt && <> · {t.finishedAt}: {new Date(step.endedAt).toLocaleString()}</>}</p>
          {step.kind === "helper" && <><p>{S.helpers.statuses[step.status]}</p><Detail label={S.helpers.task} value={step.task} />{step.childSessionId && <a className="underline" href={sessionPath(step.childSessionId)}>{S.helpers.open}</a>}</>}
          {step.kind === "tool" && <><Detail label={t.input} value={step.input} /><Detail label={t.output} value={step.output} /></>}
          {step.kind === "knowledge" && <><p>{t.statuses[step.status]}</p><Detail label={t.query} value={step.query} />{step.passages.map((passage, i) => <Detail key={i} label={passage.source} value={passage.snippet} />)}</>}
        </div>
      </details>;
    })}</div>
  </div>;
}
export function SessionTraceView({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [trace, setTrace] = useState<SessionTrace | null>(null);
  useEffect(() => {
    let current = true;
    setTrace(null);
    void request(() => window.loom.sessions.trace(sessionId)).then((value) => {
      if (current) setTrace(value);
    }).catch(() => {});
    return () => { current = false; };
  }, [sessionId, running]);
  return <TraceTimeline trace={trace} />;
}
