import { randomUUID } from "node:crypto";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { WorkflowFileStore } from "./workflow-files.js";
import type { createSessionRunner } from "./session-runner.js";
import { MAX_MESSAGE_TEXT, MAX_REPLY_TEXT, type SessionEvent } from "./sessions/session.js";
import type { SavedWorkflow, WorkflowRun, WorkflowRunChanged, WorkflowRunResult, WorkflowRunStep } from "./workflows/workflow.js";
import { checkRunResources, RUN_TIMEOUT_MS } from "./run-resources.js";
import { S, scheduleDateTime } from "./strings.js";

const errors = S.workflows.runErrors;
type Outcome = { response: string } | { error: string };

export function createWorkflowRunner(options: {
  workflows: Pick<WorkflowFileStore, "get" | "writeRun">;
  runner: Pick<ReturnType<typeof createSessionRunner>, "send">;
  agents: Pick<AgentFileStore, "get">;
  projects: Pick<ProjectFileStore, "get">;
  now?: () => number;
  onRunChanged?: (change: WorkflowRunChanged) => void;
  onSessionEvent?: (event: SessionEvent) => void;
}) {
  const now = options.now ?? Date.now;
  const active = new Set<string>();
  const pending = new Set<Promise<void>>();
  let stopped = false;
  const interruptions = new Set<() => void>();
  async function write(workflow: SavedWorkflow, run: WorkflowRun) {
    const written = await options.workflows.writeRun(workflow.id, structuredClone(run), workflow.createdAt);
    if (written) {
      try { options.onRunChanged?.({ workflowId: workflow.id, run: structuredClone(run) }); }
      catch { /* Renderer failures must not interrupt a saved run. */ }
    }
    return written;
  }
  async function send(workflow: SavedWorkflow, run: WorkflowRun, step: WorkflowRunStep, index: number, closed: Promise<void>): Promise<Outcome> {
    let sending = true;
    let outcome: Outcome | undefined;
    let resolve!: (outcome: Outcome) => void;
    const completion = new Promise<Outcome>((done) => { resolve = done; });
    const result = await options.runner.send(null, { agentId: step.agentId, projectId: step.projectId, text: step.prompt }, (event) => {
      try { options.onSessionEvent?.(event); } catch { /* A renderer failure must not lose the result. */ }
      if (outcome) return;
      if (event.type === "done") outcome = { response: event.message.text };
      else if (event.type === "error") outcome = { error: S.schedules.reasons[event.code === "busy" ? "failed" : event.code] };
      if (outcome && !sending) resolve(outcome);
    }, { timeoutMs: RUN_TIMEOUT_MS,
      title: S.workflows.sessionTitle(workflow.name, index + 1, run.steps.length, scheduleDateTime(now())) }).catch(() => undefined);
    if (!result) return { error: S.schedules.reasons.failed };
    sending = false;
    // Setup events may use a temporary ID. Only the send result confirms a saved session.
    if ("sessionId" in result) {
      step.sessionId = result.sessionId;
      if (!stopped) {
        // The session is already live. Keep its slot until a terminal event even
        // if this intermediate save fails; the outcome save retries the session id.
        try { await write(workflow, run); } catch { /* Persist the outcome after completion. */ }
      }
    } else outcome = { error: S.schedules.reasons[result.error] };
    if (stopped) return { error: errors.closedDuringRun };
    return outcome ?? Promise.race([completion, closed.then(() => ({ error: errors.closedDuringRun }))]);
  }
  async function execute(workflow: SavedWorkflow, run: WorkflowRun) {
    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    interruptions.add(close);
    let current = run.steps[0];
    async function fail(error: string) {
      current.status = "failed"; current.error = stopped ? errors.closedDuringRun : error;
      delete current.response;
      for (const step of run.steps) if (step.status === "pending") step.status = "cancelled";
      run.status = "failed"; run.finishedAt = new Date(now()).toISOString();
      await write(workflow, run);
    }
    try {
      let previous = "";
      for (const [index, step] of run.steps.entries()) {
        current = step;
        if (stopped) { await fail(errors.closedDuringRun); return; }
        const parts = step.prompt.split("{{output}}");
        const length = parts.reduce((total, part) => total + part.length, 0) + (parts.length - 1) * previous.length;
        // A rejected prompt is never sent, so keep its template in history.
        if (length > MAX_MESSAGE_TEXT) { await fail(errors.promptTooLong); return; }
        step.prompt = parts.join(previous);
        if (!step.prompt.trim()) { await fail(errors.promptEmpty); return; }
        step.status = "running";
        if (!await write(workflow, run)) throw new Error();
        const resource = await Promise.race([checkRunResources(step, options.agents, options.projects), closed]);
        if (stopped) { await fail(errors.closedDuringRun); return; }
        if (resource) {
          await fail(errors.resource(S.schedules.reasons[resource], resource.startsWith("agent") ? step.agentId : step.projectId!));
          return;
        }
        const outcome = await send(workflow, run, step, index, closed);
        if (stopped) { await fail(errors.closedDuringRun); return; }
        if ("error" in outcome) { await fail(outcome.error); return; }
        previous = outcome.response;
        step.response = previous.slice(0, MAX_REPLY_TEXT); step.status = "done";
        if (index === run.steps.length - 1) { run.status = "done"; run.finishedAt = new Date(now()).toISOString(); }
        if (!await write(workflow, run)) throw new Error();
      }
    } catch {
      try { await fail(errors.storage); } catch { /* Startup recovery retries a run that could not be saved. */ }
    } finally { interruptions.delete(close); }
  }
  return {
    isRunning: (id: string) => active.has(id),
    async run(id: string): Promise<WorkflowRunResult> {
      if (stopped) return { ok: false, reason: "notRunning" };
      const saved = await options.workflows.get(id);
      if (stopped) return { ok: false, reason: "notRunning" };
      if (!saved) return { ok: false, reason: "notFound" };
      if (active.has(id)) return { ok: false, reason: "alreadyRunning" };
      if (active.size >= 2) return { ok: false, reason: "limit" };
      const workflow = structuredClone(saved);
      const run: WorkflowRun = { id: randomUUID(), startedAt: new Date(now()).toISOString(), status: "running",
        steps: workflow.steps.map((step) => ({ stepId: step.id, agentId: step.agentId,
          ...(step.projectId ? { projectId: step.projectId } : {}), prompt: step.prompt, status: "pending" })) };
      active.add(id);
      const started = write(workflow, run);
      const work = started.then(async (written) => { if (written) await execute(workflow, run); })
        .catch(() => {}).finally(() => { active.delete(id); pending.delete(work); });
      pending.add(work);
      return await started ? { ok: true, runId: run.id } : { ok: false, reason: "notFound" };
    },
    stop(): Promise<void> {
      stopped = true;
      for (const close of interruptions) close();
      return Promise.allSettled([...pending]).then(() => {});
    },
  };
}
