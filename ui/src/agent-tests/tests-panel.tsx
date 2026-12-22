import { useEffect, useState } from "react";
import { S } from "../../../src/strings";
import { validTestCases, type AgentTestCase, type CaseResult, type CheckKind, type TestRun } from "../../../src/agent-tests/agent-tests";
import { validateRegex } from "../../../src/guardrails/guardrails";
import { priceUsage } from "../../../src/sessions/session-usage";
import type { SavedAgent } from "../../../src/agents/agent";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Field, Hint } from "../shared";
import { request } from "../lib/bridge-request";
import { formatCost, formatDuration } from "../usage/usage-format";
import { SessionTraceView } from "../sessions/session-trace-view";

const t = S.agentTests;
const blank = (): AgentTestCase => ({ id: crypto.randomUUID(), name: "", prompt: "", checks: [{ kind: "contains", value: "" }] });
function CaseEditor({ value, onSave, onCancel }: { value: AgentTestCase; onSave: (value: AgentTestCase) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(value);
  function patchCheck(index: number, patch: Partial<AgentTestCase["checks"][number]>) {
    setDraft((current) => ({ ...current, checks: current.checks.map((check, i) => i === index ? { ...check, ...patch } : check) }));
  }
  return <div className="form"><h3>{value.name ? t.edit : t.add}</h3>
    <Field label={t.name}><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
    <Field label={t.prompt}><Textarea rows={4} value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} /></Field>
    <h4>{t.checks}</h4>
    {draft.checks.map((check, index) => <div className="test-check" key={index}>
      <Field label={t.kind}><select className="test-select" value={check.kind} onChange={(e) => patchCheck(index, { kind: e.target.value as CheckKind })}>
        {(Object.keys(t.kinds) as CheckKind[]).map((kind) => <option value={kind} key={kind}>{t.kinds[kind]}</option>)}
      </select></Field>
      <Field label={t.value} error={check.kind === "regex" && check.value ? validateRegex(check.value) : undefined}><Textarea rows={2} value={check.value} onChange={(e) => patchCheck(index, { value: e.target.value })} /></Field>
      {(check.kind === "contains" || check.kind === "notContains") && <label className="test-checkbox"><input type="checkbox" checked={!!check.ignoreCase} onChange={(e) => patchCheck(index, { ignoreCase: e.target.checked })} /> {t.ignoreCase}</label>}
      <Button type="button" variant="outline" size="sm" disabled={draft.checks.length === 1} onClick={() => setDraft({ ...draft, checks: draft.checks.filter((_, i) => i !== index) })}>{t.removeCheck}</Button>
    </div>)}
    <div className="button-row"><Button type="button" variant="outline" onClick={() => setDraft({ ...draft, checks: [...draft.checks, { kind: "contains", value: "" }] })}>{t.addCheck}</Button></div>
    {!validTestCases([draft]) && <Hint>{t.invalid}</Hint>}
    <div className="button-row"><Button type="button" disabled={!validTestCases([draft])} onClick={() => onSave(draft)}>{t.save}</Button><Button type="button" variant="outline" onClick={onCancel}>{t.cancel}</Button></div>
  </div>;
}
function Result({ result }: { result: CaseResult }) {
  return <details className="test-result"><summary><strong>{result.name}</strong><span className={`test-status ${result.status}`}>{t[result.status]}</span></summary>
    <div className="test-result-body">{result.error && <Hint error>{result.error}</Hint>}
      <ul>{result.checks.map((check, index) => <li key={index}><strong>{check.passed ? t.passed : t.failed}</strong> · {t.kinds[check.check.kind]}: {check.check.value}<p>{check.reason}</p></li>)}</ul>
      {result.answer && (result.held ? <details><summary>{S.guardrails.show}</summary><h4>{t.answer}</h4><pre>{result.answer}</pre></details> : <><h4>{t.answer}</h4><pre>{result.answer}</pre></>)}
      <Hint>{formatDuration(result.durationMs)}{result.tokensIn !== undefined && result.tokensOut !== undefined ? ` · ${S.sessions.trace.tokenCount(result.tokensIn + result.tokensOut)}` : ""}</Hint>
      {result.sessionId && <details><summary>{t.trace}</summary><SessionTraceView sessionId={result.sessionId} running={false} /></details>}
    </div>
  </details>;
}
export function TestsPanel({ agent }: { agent: SavedAgent }) {
  const [cases, setCases] = useState<AgentTestCase[]>([]);
  const [history, setHistory] = useState<TestRun[]>([]);
  const [editing, setEditing] = useState<AgentTestCase>();
  const [selected, setSelected] = useState<AgentTestCase[]>();
  const [active, setActive] = useState<TestRun>();
  const [running, setRunning] = useState(false);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let mounted = true;
    void Promise.all([request(() => window.loom.agentTests.list(agent.id)), request(() => window.loom.agentTests.history(agent.id)), request(() => window.loom.agentTests.status(agent.id))]).then(([cases, runs, status]) => { if (mounted) { setCases(cases); setHistory(runs); setLoaded(true); if (status) { setActive(status.run); setTotal(status.total); setRunning(true); } } }).catch(() => { if (mounted) setError(true); });
    const unsubscribe = window.loom.agentTests.onProgress((event) => { if (event.agentId === agent.id && mounted) { setActive(event.run); setRunning(event.running); setTotal(event.total); if (!event.running) setHistory((current) => [event.run, ...current.filter((run) => run.id !== event.run.id)].slice(0, 50)); } });
    return () => { mounted = false; unsubscribe(); };
  }, [agent.id]);
  async function save(next: AgentTestCase[]) {
    try { await request(() => window.loom.agentTests.save(agent.id, next)); setCases(next); setEditing(undefined); setError(false); } catch { setError(true); }
  }
  async function run() {
    if (!selected) return;
    const ids = selected.map((test) => test.id); setTotal(ids.length); setSelected(undefined); setRunning(true); setActive({ id: "pending", startedAt: new Date().toISOString(), results: [] });
    try { const result = await request(() => window.loom.agentTests.run(agent.id, ids)); setActive(result); setHistory((current) => [result, ...current.filter((run) => run.id !== result.id)].slice(0, 50)); }
    catch { setError(true); } finally { setRunning(false); }
  }
  const judgeCount = selected?.reduce((n, item) => n + item.checks.filter((check) => check.kind === "judge").length, 0) ?? 0;
  const calls = (selected?.length ?? 0) + judgeCount;
  const cost = priceUsage({ model: agent.backend.model, tokensIn: 1000 * calls, tokensOut: 500 * calls }).estimatedCost;
  return <Card className="panel tests-panel"><div className="test-heading"><div><h2>{t.title}</h2><Hint>{t.description}</Hint></div><div className="button-row"><Button disabled={running || !!editing || !loaded} variant="outline" onClick={() => setEditing(blank())}>{t.add}</Button><Button disabled={running || !!editing || !loaded || !cases.length || !!agent.imported} onClick={() => setSelected(cases)}>{t.runAll}</Button></div></div>
    {error && <Hint error>{t.error}</Hint>}
    {editing ? <CaseEditor key={editing.id} value={editing} onCancel={() => setEditing(undefined)} onSave={(test) => { void save(cases.some((c) => c.id === test.id) ? cases.map((c) => c.id === test.id ? test : c) : [...cases, test]); }} /> : <>
      {!loaded && !error && <Hint>{t.loading}</Hint>}
      {loaded && !cases.length && <Hint>{t.empty}</Hint>}
      {cases.map((test) => { const last = history.flatMap((run) => run.results).find((result) => result.caseId === test.id); return <div className="test-case" key={test.id}><div><strong>{test.name}</strong><p className="hint">{last ? t[last.status] : t.never}</p></div><div className="button-row"><Button size="sm" variant="outline" disabled={running} onClick={() => setEditing(test)}>{t.edit}</Button><Button size="sm" variant="outline" disabled={running} onClick={() => { void save(cases.filter((item) => item.id !== test.id)); }}>{t.remove}</Button><Button size="sm" disabled={running || !!agent.imported} onClick={() => setSelected([test])}>{t.run}</Button></div></div>; })}
    </>}
    {running && <div role="status" className="test-progress"><p>{t.running(active?.results.length ?? 0, total || cases.length)}</p><Button variant="outline" onClick={() => { void request(() => window.loom.agentTests.cancel(agent.id)); }}>{t.stop}</Button></div>}
    {active && active.results.length > 0 && <section><h3>{t.results}</h3>{active.results.map((result) => <Result key={result.caseId} result={result} />)}</section>}
    <section><h3>{t.history}</h3>{!history.length ? <Hint>{t.noHistory}</Hint> : history.map((run) => <details className="test-result" key={run.id}><summary><time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time><span>{t.passCount(run.results.filter((item) => item.status === "passed").length, run.results.length)}</span></summary>{run.results.map((result) => <Result key={result.caseId} result={result} />)}</details>)}</section>
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(undefined); }}><DialogContent><DialogHeader><DialogTitle>{t.estimateTitle}</DialogTitle><DialogDescription>{t.estimate(calls, judgeCount)}</DialogDescription></DialogHeader><p>{cost === undefined ? t.noCost : t.cost(formatCost(cost))}</p><DialogFooter><Button variant="outline" onClick={() => setSelected(undefined)}>{t.cancel}</Button><Button onClick={() => { void run(); }}>{t.confirm}</Button></DialogFooter></DialogContent></Dialog>
  </Card>;
}
