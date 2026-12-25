import { traceStepLabel } from "../../../src/sessions/session-trace";
import { useEffect, useState } from "react";
import { Bot, Search, Wrench, ChevronRight, Users, Scale, ShieldCheck } from "lucide-react";
import { S } from "../../../src/strings";
import { traceSummary, traceEndText, type SessionTrace, type TraceStep } from "../../../src/sessions/session-trace";
import { countFormat, formatDuration } from "../usage/usage-format";
import { sessionPath } from "../lib/hash-router";
import { request } from "../lib/bridge-request";
import { Button } from "../components/ui/button";

const t = S.sessions.trace;
const STEP_ICONS: Record<TraceStep["kind"], typeof Bot> = { model: Bot, notice: Bot, tool: Wrench, knowledge: Search, helper: Users, judge: Scale, guardrail: ShieldCheck };
function duration(step: TraceStep) { return step.durationMs === undefined ? "—" : formatDuration(step.durationMs); }
function tokens(step: TraceStep) { return step.tokensIn === undefined || step.tokensOut === undefined ? "—" : t.tokenCount(step.tokensIn + step.tokensOut); }
function elapsed(startedAt: string, now: number) { return Math.max(0, now - Date.parse(startedAt)); }
function liveDuration(step: TraceStep, running: boolean, now: number) {
  return running && step.kind !== "notice" && !step.endedAt && step.durationMs === undefined ? formatDuration(elapsed(step.startedAt, now)) : duration(step);
}
function Detail({ label, value }: { label: string; value: string }) {
  return <div className="trace-detail"><strong>{label}</strong><pre>{value}</pre></div>;
}
export function TraceTimeline({ trace, running = false }: { trace: SessionTrace | null; running?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const live = running && trace !== null;
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!trace) return <p className="trace-empty">{t.empty}</p>;
  const summary = traceSummary(trace);
  return <div className="trace-view">
    <div className="trace-summary">
      <div><span>{t.duration}</span><strong>{formatDuration(running ? elapsed(trace.startedAt, now) : summary.durationMs)}</strong></div>
      <div><span>{t.tokens}</span><strong>{summary.tokens === undefined ? "—" : countFormat.format(summary.tokens)}</strong></div>
      <div><span>{t.steps}</span><strong>{countFormat.format(summary.steps)}</strong></div>
      <div><span>{running ? t.status : t.ended}</span><strong>{running ? t.running : traceEndText(trace.end)}</strong></div>
    </div>
    {trace.truncated && <p>{t.truncated}</p>}
    <div className="trace-steps">{trace.steps.map((step, index) => {
      const Icon = STEP_ICONS[step.kind];
      const label = traceStepLabel(step);
      return <details className="trace-step" key={index}><summary><ChevronRight className="trace-chevron" size={18} aria-hidden="true" /><Icon size={18} aria-hidden="true" /><strong>{label}</strong><span>{liveDuration(step, running, now)}</span><span>{tokens(step)}</span></summary>
        <div className="trace-content"><p>{t.started}: {new Date(step.startedAt).toLocaleString()}{step.endedAt && <> · {t.finishedAt}: {new Date(step.endedAt).toLocaleString()}</>}</p>
          {step.kind === "helper" && <><p>{S.helpers.statuses[step.status]}</p><Detail label={S.helpers.task} value={step.task} />{step.childSessionId && <Button asChild variant="ghost" size="xs"><a href={sessionPath(step.childSessionId)}>{S.helpers.open}</a></Button>}</>}
          {step.kind === "tool" && <><Detail label={t.input} value={step.input} /><Detail label={t.output} value={step.output} /></>}
          {step.kind === "knowledge" && <><p>{t.statuses[step.status]}</p><Detail label={t.query} value={step.query} />{!!step.alreadyInConversation && <p>{t.alreadyInConversation(step.alreadyInConversation)}</p>}{step.passages.map((passage, i) => <Detail key={i} label={passage.source} value={passage.snippet} />)}</>}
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
  return <TraceTimeline trace={trace} running={running} />;
}
