import { useEffect, useState } from "react";
import { Bot, Search, Wrench } from "lucide-react";
import { S } from "../../../src/strings";
import type { SessionTrace, TraceStep } from "../../../src/sessions/session-trace";
import { request } from "../lib/bridge-request";

const t = S.sessions.trace;
function duration(step: TraceStep) { return step.durationMs === undefined ? "—" : t.milliseconds(step.durationMs); }
function tokens(step: TraceStep) { return step.tokensIn === undefined || step.tokensOut === undefined ? "—" : t.tokenCount(step.tokensIn + step.tokensOut); }
function Detail({ label, value }: { label: string; value: string }) {
  return <div className="trace-detail"><strong>{label}</strong><pre>{value}</pre></div>;
}
export function TraceTimeline({ trace }: { trace: SessionTrace | null }) {
  if (!trace) return <p className="trace-empty">{t.empty}</p>;
  const intervals = trace.steps.filter((step) => step.endedAt).map((step) => [Date.parse(step.startedAt), Date.parse(step.endedAt!)] as const).sort((a, b) => a[0] - b[0]);
  let durationMs = 0, end = 0;
  for (const [start, stop] of intervals) { durationMs += Math.max(0, stop - Math.max(start, end)); end = Math.max(end, stop); }
  const counted = trace.steps.filter((step) => step.tokensIn !== undefined && step.tokensOut !== undefined);
  const tokenCount = counted.reduce((n, step) => n + step.tokensIn! + step.tokensOut!, 0);
  return <div className="trace-view">
    <div className="trace-summary">
      <div><span>{t.duration}</span><strong>{t.milliseconds(durationMs)}</strong></div>
      <div><span>{t.tokens}</span><strong>{counted.length ? tokenCount.toLocaleString() : "—"}</strong></div>
      <div><span>{t.steps}</span><strong>{trace.steps.length}</strong></div>
      <div><span>{t.ended}</span><strong>{t.reasons[trace.end.reason]}</strong></div>
    </div>
    {(trace.end.reason === "error" || trace.end.reason === "limit") && <p>{trace.end.reason === "error" ? trace.end.message : trace.end.limit}</p>}
    <div className="trace-steps">{trace.steps.map((step, index) => {
      const Icon = step.kind === "model" ? Bot : step.kind === "tool" ? Wrench : Search;
      const label = step.kind === "model" ? t.model : step.kind === "tool" ? `${t.tool}: ${step.name}` : t.knowledge;
      return <details className="trace-step" key={index}><summary><Icon size={18} aria-hidden="true" /><strong>{label}</strong><span>{duration(step)}</span><span>{tokens(step)}</span></summary>
        <div className="trace-content"><p>{t.started}: {new Date(step.startedAt).toLocaleString()}{step.endedAt && <> · {t.finishedAt}: {new Date(step.endedAt).toLocaleString()}</>}</p>
          {step.kind === "tool" && <><Detail label={t.input} value={step.input} /><Detail label={t.output} value={step.output} /></>}
          {step.kind === "knowledge" && <><p>{t.statuses[step.status]}</p><Detail label={t.query} value={step.query} />{step.passages.map((passage, i) => <Detail key={i} label={passage.source} value={passage.snippet} />)}</>}
        </div>
      </details>;
    })}</div>
  </div>;
}
export function SessionTraceView({ sessionId, running }: { sessionId: string; running: boolean }) {
  const [trace, setTrace] = useState<SessionTrace | null>(null);
  useEffect(() => { let current = true; setTrace(null); void request(() => window.loom.sessions.trace(sessionId)).then((value) => { if (current) setTrace(value); }).catch(() => {}); return () => { current = false; }; }, [sessionId, running]);
  return <TraceTimeline trace={trace} />;
}
