import { useCallback, useEffect, useRef, useState } from "react";
import type { SavedWorkflow, WorkflowInput, WorkflowRun } from "../../../src/workflows/workflow.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Hint, ProfileCard, RetryHint } from "../shared";
import { listWorkflowRuns, onWorkflowRunChanged, runWorkflow } from "../lib/workflow-store";
import { mergeById } from "../lib/use-saved-list";
import { sessionPath } from "../lib/hash-router";
import { relativeRunTime } from "../schedules/run-history";
import { WorkflowForm, type WorkflowResources } from "./workflow-form";

const text = S.workflows;
const history = S.schedules.history;
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const compare = (a: WorkflowRun, b: WorkflowRun) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id);

function RunSteps({ run, resources }: { run: WorkflowRun; resources: WorkflowResources }) {
  return <ol className="form">
    {run.steps.map((step, index) => <li key={step.stepId} className="form">
      <div className="button-row"><strong>{text.step(index + 1)}</strong>
        <span>{resources.agents.find((agent) => agent.id === step.agentId)?.identity.name
          ?? (resources.agentsLoading ? S.schedules.agentLoading : resources.agentsError ? S.schedules.agentUnknown : text.missingAgent(step.agentId))}</span>
        <Badge className={step.status === "failed" ? "text-destructive" : undefined}>{text.status[step.status]}</Badge>
      </div>
      {step.error && <p className="error">{step.error}</p>}
      {step.sessionId && <a href={sessionPath(step.sessionId)}>{history.openSession}</a>}
    </li>)}
  </ol>;
}

export function WorkflowDetail({ initial, resources, onSave, onDelete, onDirtyChange }: {
  initial?: SavedWorkflow; resources: WorkflowResources; onSave: (input: WorkflowInput) => Promise<void>;
  onDelete: () => void; onDirtyChange: (dirty: boolean) => void;
}) {
  const [dirty, setDirty] = useState(false);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<string>();
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const current = useRef(runs);
  const [loading, setLoading] = useState(!!initial);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const inFlight = useRef(false);
  const changed = useCallback((dirty: boolean) => { setDirty(dirty); onDirtyChange(dirty); }, [onDirtyChange]);
  const id = initial?.id;
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const updates = new Map<string, WorkflowRun>();
    const update = (runs: WorkflowRun[]) => { current.current = runs; setRuns(runs); };
    // Subscribe before loading, then overlay events so a slow read cannot roll progress back.
    const unsubscribe = onWorkflowRunChanged((change) => {
      if (change.workflowId !== id) return;
      const previous = current.current.find((run) => run.id === change.run.id);
      updates.set(change.run.id, change.run);
      update(mergeById(current.current, [change.run], compare));
      const messages = change.run.steps.flatMap((step, index) => step.status !== "pending" && step.status !== "cancelled"
        && step.status !== previous?.steps[index]?.status ? [text.announcement(index + 1, text.status[step.status])] : []);
      const cancelledSteps = change.run.steps.filter((step, index) => step.status === "cancelled" && previous?.steps[index]?.status !== "cancelled").length;
      if (cancelledSteps) messages.push(text.cancelledSteps(cancelledSteps));
      if (messages.length) setAnnouncement(messages.join(" "));
      else if (!previous) setAnnouncement(text.runAnnouncement(text.status[change.run.status]));
    });
    setLoading(true); setLoadError(false);
    void listWorkflowRuns(id).then((saved) => {
      if (!cancelled) update(mergeById(saved, [...updates.values()], compare));
    }).catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; unsubscribe(); };
  }, [id, revision]);
  const running = runs.some((run) => run.status === "running");
  const latest = runs.find((run) => run.status === "running") ?? runs[0];
  async function run() {
    if (!id || dirty || running || inFlight.current || loading || loadError) return;
    inFlight.current = true; setStarting(true); setRunError(undefined);
    try {
      const result = await runWorkflow(id);
      if (!result.ok) setRunError(text.runReasons[result.reason]);
      // Refresh also covers a completed run whose events arrived before this reply.
      setRevision((value) => value + 1);
    } catch { setRunError(text.runError); }
    finally { inFlight.current = false; setStarting(false); }
  }
  return <>
    <WorkflowForm initial={initial} resources={resources} onSave={onSave} onDelete={onDelete}
      onDirtyChange={changed} running={running || starting || loading || loadError} />
    <div className="form">
      <Button type="button" className="self-start" disabled={!initial || dirty || running || starting || loading || loadError} onClick={() => { void run(); }}>{text.run}</Button>
      {runError && <Hint error>{runError}</Hint>}
      <p aria-label={text.progress} aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
      {latest && <ProfileCard title={text.latestRun}><RunSteps run={latest} resources={resources} /></ProfileCard>}
      {initial && <ProfileCard title={history.count(runs.length)}>
        <div className="form">
          {loading && !runs.length && <Hint>{history.loading}</Hint>}
          {loadError && <RetryHint onRetry={() => setRevision((value) => value + 1)}>{history.loadError}</RetryHint>}
          {!loading && !loadError && !runs.length && <Hint>{text.history.empty}</Hint>}
          {runs.map((run) => <details key={run.id} className="schedule-run">
            <summary><time dateTime={run.startedAt}>{absolute.format(new Date(run.startedAt))}</time>
              <span className="hint">{relativeRunTime(run.startedAt)}</span><Badge>{text.status[run.status]}</Badge>
            </summary>
            <div className="profile-disclosure-content"><RunSteps run={run} resources={resources} /></div>
          </details>)}
        </div>
      </ProfileCard>}
    </div>
  </>;
}
