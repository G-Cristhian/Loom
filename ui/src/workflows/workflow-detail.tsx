import { requestError } from "../lib/bridge-request";
import { GuardrailNote } from "../guardrails/guardrail-note";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { SavedWorkflow, WorkflowInput, WorkflowRun } from "../../../src/workflows/workflow.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Badge } from "../components/ui/badge";
import { Hint, ProfileCard, RetryHint } from "../shared";
import {
  continueWorkflow,
  listWorkflowRuns,
  onWorkflowRunChanged,
  runWorkflow,
  stopWorkflow,
} from "../lib/workflow-store";
import { mergeById } from "../lib/use-saved-list";
import { sessionPath } from "../lib/hash-router";
import { RunHistoryRow } from "../schedules/run-history";
import { WorkflowForm, type WorkflowResources } from "./workflow-form";
import { parallelGroups, parallelOutput } from "../../../src/workflows/parallel-groups.js";
import { WorkflowGroup } from "./workflow-group";
import { ConditionLabel } from "./workflow-condition";

const text = S.workflows;
const history = S.schedules.history;
const historyLabels = { ...text.status, paused: text.history.paused };
const latestRun = (runs: WorkflowRun[]) =>
  runs.find((run) => run.status === "running" || run.status === "paused") ?? runs[0];
const compare = (a: WorkflowRun, b: WorkflowRun) =>
  b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id);

const pausedStep = (run: WorkflowRun) => run.steps.map((step) => step.status).lastIndexOf("done");

function RunSteps({
  run,
  resources,
  reviewControls,
}: {
  run: WorkflowRun;
  resources: WorkflowResources;
  reviewControls?: ReactNode;
}) {
  const reviewStep = run.status === "paused" && reviewControls ? pausedStep(run) : -1;
  return (
    <ol className="form">
      {parallelGroups(run.steps).map(({ start, end }) => (
        <WorkflowGroup key={run.steps[start].stepId} start={start} end={end} list>
          {run.steps.slice(start, end + 1).map((step, offset) => {
            const index = start + offset;
            return (
              <li key={step.stepId} className="form">
                <div className="button-row">
                  <strong>{text.step(index + 1)}</strong>
                  <span>
                    {resources.agents.find((agent) => agent.id === step.agentId)?.identity.name ??
                      (resources.agentsLoading
                        ? S.schedules.agentLoading
                        : resources.agentsError
                          ? S.schedules.agentUnknown
                          : text.missingAgent(step.agentId))}
                  </span>
                  {step.guardrail && !step.guardrail.held && (
                    <Badge>
                      {step.guardrail.rules.length
                        ? S.guardrails.flaggedStatus
                        : S.sessions.trace.guardrailOutcomes.blocked}
                    </Badge>
                  )}
                  <Badge className={step.status === "failed" ? "text-destructive" : undefined}>
                    {text.status[step.status]}
                  </Badge>
                </div>
                {step.guardrail && <GuardrailNote guardrail={step.guardrail} />}
                {step.condition && (
                  <ConditionLabel
                    condition={step.condition}
                    index={index}
                    stepIds={run.steps.map((item) => item.stepId)}
                  />
                )}
                {step.route && (
                  <Hint>
                    {step.route === "match" ? text.condition.matched : text.condition.notMatched}
                  </Hint>
                )}
                {step.error && <p className="error">{step.error}</p>}
                {step.sessionId && <a href={sessionPath(step.sessionId)}>{history.openSession}</a>}
                {index === reviewStep && (
                  <>
                    <div className="whitespace-pre-wrap break-words">
                      {parallelOutput(
                        run.steps.slice(start, end + 1).map((member) => member.response!),
                        start,
                      )}
                    </div>
                    {reviewControls}
                  </>
                )}
              </li>
            );
          })}
        </WorkflowGroup>
      ))}
    </ol>
  );
}

export function WorkflowDetail({
  initial,
  resources,
  onSave,
  onDelete,
  onDirtyChange,
}: {
  initial?: SavedWorkflow;
  resources: WorkflowResources;
  onSave: (input: WorkflowInput) => Promise<void>;
  onDelete: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [dirty, setDirty] = useState(false);
  const [starting, setStarting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const reviewPending = useRef(false);
  const [runError, setRunError] = useState<string>();
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const current = useRef(runs);
  const [loading, setLoading] = useState(!!initial);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const changed = useCallback(
    (dirty: boolean) => {
      setDirty(dirty);
      onDirtyChange(dirty);
    },
    [onDirtyChange],
  );
  const id = initial?.id;
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const updates = new Map<string, WorkflowRun>();
    const update = (runs: WorkflowRun[]) => {
      current.current = runs;
      setRuns(runs);
    };
    const unsubscribe = onWorkflowRunChanged((change) => {
      if (change.workflowId !== id) return;
      const previous = current.current.find((run) => run.id === change.run.id);
      updates.set(change.run.id, change.run);
      update(mergeById(current.current, [change.run], compare));
      if (change.run.status !== previous?.status) {
        if (change.run.status === "paused") {
          setAnnouncement(text.pausedAnnouncement(pausedStep(change.run) + 1));
          return;
        }
        if (previous?.status === "paused" && change.run.status === "running") {
          setAnnouncement(text.continuedAnnouncement);
          return;
        }
      }
      const messages = change.run.steps.flatMap((step, index) =>
        step.status !== "pending" &&
        step.status !== "cancelled" &&
        step.status !== "skipped" &&
        step.status !== previous?.steps[index]?.status
          ? [text.announcement(index + 1, text.status[step.status])]
          : [],
      );
      const cancelledSteps = change.run.steps.filter(
        (step, index) =>
          step.status === "cancelled" && previous?.steps[index]?.status !== "cancelled",
      ).length;
      if (cancelledSteps) messages.push(text.cancelledSteps(cancelledSteps));
      const skippedSteps = change.run.steps.filter(
        (step, index) => step.status === "skipped" && previous?.steps[index]?.status !== "skipped",
      ).length;
      if (skippedSteps) messages.push(text.skippedSteps(skippedSteps));
      if (
        change.run.status !== previous?.status &&
        ["done", "failed", "stopped"].includes(change.run.status)
      ) {
        messages.push(text.runAnnouncement(text.status[change.run.status]));
      }
      if (messages.length) setAnnouncement(messages.join(" "));
      else if (!previous) setAnnouncement(text.runAnnouncement(text.status[change.run.status]));
    });
    setLoading(true);
    setLoadError(false);
    void listWorkflowRuns(id)
      .then((saved) => {
        if (!cancelled) {
          const merged = mergeById(saved, [...updates.values()], compare);
          update(merged);
          const latest = latestRun(merged);
          if (!updates.size && latest?.status === "paused")
            setAnnouncement(text.pausedAnnouncement(pausedStep(latest) + 1));
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [id, revision]);
  const latest = latestRun(runs);
  const running = latest?.status === "running";
  const paused = latest?.status === "paused";
  async function run() {
    if (!id || dirty || running || paused || starting || reviewing || loading || loadError) return;
    setStarting(true);
    setRunError(undefined);
    try {
      const result = await runWorkflow(id);
      if (!result.ok) setRunError(text.runReasons[result.reason]);
      setRevision((value) => value + 1);
    } catch (error) {
      setRunError(requestError(error, text.runError));
    } finally {
      setStarting(false);
    }
  }
  async function review(resume: boolean) {
    if (!id || (!paused && (resume || !running)) || reviewPending.current) return;
    reviewPending.current = true;
    setReviewing(true);
    setRunError(undefined);
    try {
      const result = await (resume ? continueWorkflow : stopWorkflow)(id, latest.id);
      if (!result.ok) setRunError(text.runReasons[result.reason]);
      setRevision((value) => value + 1);
    } catch (error) {
      setRunError(requestError(error, text.reviewError));
    } finally {
      reviewPending.current = false;
      setReviewing(false);
    }
  }
  return (
    <>
      <WorkflowForm
        initial={initial}
        resources={resources}
        onSave={onSave}
        onDelete={onDelete}
        onDirtyChange={changed}
        deleteDisabled={running || paused || starting || reviewing}
      />
      {paused && <Hint>{text.deletePaused}</Hint>}
      <div className="form">
        <Button
          type="button"
          className="self-start"
          disabled={
            !initial || dirty || running || paused || starting || reviewing || loading || loadError
          }
          onClick={() => {
            void run();
          }}
        >
          {text.run}
        </Button>
        {runError && <Hint error>{runError}</Hint>}
        <p
          role="status"
          aria-label={text.progress}
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {announcement}
        </p>
        {latest && (
          <ProfileCard title={text.latestRun}>
            {(paused || latest.status === "stopped" || latest.status === "held") && (
              <Badge>{text.status[latest.status]}</Badge>
            )}
            {latest.status === "held" && <a href="#/review">{S.guardrails.openReview}</a>}
            {running && (
              <Button
                type="button"
                variant="outline"
                disabled={reviewing}
                onClick={() => {
                  void review(false);
                }}
              >
                {text.stop}
              </Button>
            )}
            <RunSteps
              run={latest}
              resources={resources}
              reviewControls={
                <div className="button-row">
                  <Button
                    type="button"
                    disabled={reviewing}
                    onClick={() => {
                      void review(true);
                    }}
                  >
                    {text.continue}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={reviewing}
                    onClick={() => {
                      void review(false);
                    }}
                  >
                    {text.stop}
                  </Button>
                </div>
              }
            />
          </ProfileCard>
        )}
        {initial && (
          <ProfileCard title={history.count(runs.length)}>
            <div className="form">
              {loading && !runs.length && <Hint>{history.loading}</Hint>}
              {loadError && (
                <RetryHint onRetry={() => setRevision((value) => value + 1)}>
                  {history.loadError}
                </RetryHint>
              )}
              {!loading && !loadError && !runs.length && <Hint>{text.history.empty}</Hint>}
              {runs.map((run) => (
                <RunHistoryRow
                  key={run.id}
                  startedAt={run.startedAt}
                  summary={<Badge>{historyLabels[run.status]}</Badge>}
                >
                  <RunSteps run={run} resources={resources} />
                </RunHistoryRow>
              ))}
            </div>
          </ProfileCard>
        )}
      </div>
    </>
  );
}
