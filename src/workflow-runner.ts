import { parallelGroups, parallelOutput } from "./workflows/parallel-groups.js";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { WorkflowFileStore } from "./workflow-files.js";
import type { createSessionRunner } from "./session-runner.js";
import { MAX_MESSAGE_TEXT, MAX_REPLY_TEXT, type SessionEvent } from "./sessions/session.js";
import type { SavedWorkflow, WorkflowControlResult, WorkflowRun, WorkflowRunChanged, WorkflowRunFailure, WorkflowRunResult, WorkflowRunStep } from "./workflows/workflow.js";
import { checkRunResources, RUN_TIMEOUT_MS } from "./run-resources.js";
import { S, scheduleDateTime } from "./strings.js";

const errors = S.workflows.runErrors;
const conditionTest = new vm.Script('new RegExp(pattern, ignoreCase ? "i" : "").test(previous)');
const conditionContext = vm.createContext({ pattern: "", ignoreCase: false, previous: "" });
type Outcome = { response: string } | { error: string };

export function createWorkflowRunner(options: {
  workflows: Pick<WorkflowFileStore, "get" | "writeRun" | "latestRun">;
  runner: Pick<ReturnType<typeof createSessionRunner>, "send">;
  agents: Pick<AgentFileStore, "get">;
  projects: Pick<ProjectFileStore, "get">;
  now?: () => number;
  onRunChanged?: (change: WorkflowRunChanged) => void;
  onSessionEvent?: (event: SessionEvent) => void;
}) {
  const now = options.now ?? Date.now;
  const active = new Map<string, number>();
  const slotsInUse = () => [...active.values()].reduce((total, slots) => total + slots, 0);
  const pending = new Set<Promise<unknown>>();
  const controlling = new Set<string>();
  let stopped = false;
  const interruptions = new Set<() => void>();
  async function control<T>(id: string, busy: WorkflowRunFailure["reason"], action: () => Promise<T>): Promise<T | WorkflowRunFailure> {
    if (stopped) return { ok: false, reason: "notRunning" };
    if (active.has(id) || controlling.has(id)) return { ok: false, reason: busy };
    controlling.add(id);
    const work = action().finally(() => { controlling.delete(id); pending.delete(work); });
    pending.add(work);
    return work;
  }
  async function write(workflow: SavedWorkflow, run: WorkflowRun) {
    const snapshot = structuredClone(run);
    const written = await options.workflows.writeRun(workflow.id, snapshot, workflow.createdAt);
    if (written) {
      try { options.onRunChanged?.({ workflowId: workflow.id, run: snapshot }); }
      catch { /* Renderer failures must not interrupt a saved run. */ }
    }
    return written;
  }
  async function send(workflow: SavedWorkflow, run: WorkflowRun, step: WorkflowRunStep, index: number, signal: AbortSignal, closed: Promise<void>): Promise<Outcome> {
    let sending = true;
    let outcome: Outcome | undefined;
    let resolve!: (outcome: Outcome) => void;
    const completion = new Promise<Outcome>((done) => { resolve = done; });
    const setup = options.runner.send(null, { agentId: step.agentId, projectId: step.projectId, text: step.prompt }, (event) => {
      try { options.onSessionEvent?.(event); } catch { /* A renderer failure must not lose the result. */ }
      if (outcome) return;
      if (event.type === "done") outcome = { response: event.message.text };
      else if (event.type === "error") outcome = { error: S.schedules.reasons[event.code === "busy" ? "failed" : event.code] };
      if (outcome && !sending) resolve(outcome);
    }, { timeoutMs: RUN_TIMEOUT_MS, signal,
      title: S.workflows.sessionTitle(workflow.name, index + 1, run.steps.length, scheduleDateTime(now())) }).then((result) => {
        // Quit can interrupt a stuck setup. Retain a confirmed id if it arrives
        // before the final snapshot, but never mutate an already finished run.
        if ("sessionId" in result && run.status === "running") step.sessionId = result.sessionId;
        return result;
      }).catch(() => undefined);
    const result = await Promise.race([setup, closed.then(() => undefined)]);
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
    let controllers: AbortController[] = [];
    const interrupt = () => { close(); controllers.forEach((controller) => controller.abort()); };
    interruptions.add(interrupt);
    let current = run.steps.find((step) => step.status === "pending")!;
    function finishIfComplete() {
      if (!run.steps.some((step) => step.status === "pending")) {
        run.status = "done"; run.finishedAt = new Date(now()).toISOString();
      }
    }
    async function fail(error: string) {
      current.status = "failed"; current.error = stopped ? errors.closedDuringRun : error;
      delete current.response;
      for (const step of run.steps) {
        if (step.status === "running") {
          step.status = stopped ? "failed" : "cancelled";
          step.error = stopped ? errors.closedDuringRun : errors.parallelCancelled(run.steps.indexOf(current) + 1);
          delete step.response;
        } else if (step.status === "pending") step.status = "cancelled";
      }
      run.status = "failed"; run.finishedAt = new Date(now()).toISOString();
      await write(workflow, run);
    }
    try {
      let previous = "";
      for (const { start: index, end } of parallelGroups(run.steps)) {
        const members = run.steps.slice(index, end + 1);
        const step = members[0];
        // Resume rebuilds the same ordered input from each capped saved reply.
        if (members.every((member) => member.status === "done")) {
          previous = parallelOutput(members.map((member) => member.response!), index); continue;
        }
        if (step.status !== "pending") continue;
        current = step;
        if (stopped) { await fail(errors.closedDuringRun); return; }
        if (step.condition) {
          const { mode, pattern, ignoreCase, onMatch, onNoMatch } = step.condition;
          let matched: boolean;
          try {
            Object.assign(conditionContext, { pattern, ignoreCase, previous });
            matched = mode === "text"
              ? (ignoreCase ? previous.toLocaleLowerCase().includes(pattern.toLocaleLowerCase()) : previous.includes(pattern))
              : conditionTest.runInContext(conditionContext, { timeout: 1000 });
          } catch (error) {
            const timeout = error && typeof error === "object" && "code" in error && error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT";
            await fail(timeout ? errors.conditionTimeout(index + 1) : errors.conditionFailed(index + 1));
            return;
          }
          step.route = matched ? "match" : "noMatch";
          const target = matched ? onMatch : onNoMatch;
          const to = target === undefined ? index : target === "end" ? run.steps.length : run.steps.findIndex((item) => item.stepId === target);
          if (to !== index) {
            const skipped = run.steps.slice(index, to).filter((item) => item.status === "pending");
            for (const item of skipped) item.status = "skipped";
            finishIfComplete();
            try { if (!await write(workflow, run)) throw new Error(); }
            catch (error) {
              // A failed transition was not saved. Restore it before recording failure.
              for (const item of skipped) item.status = "pending";
              delete step.route;
              run.status = "running"; delete run.finishedAt;
              throw error;
            }
            continue;
          }
        }
        const prompts: string[] = [];
        for (const member of members) {
          current = member;
          const parts = member.prompt.split("{{output}}");
          const length = parts.reduce((total, part) => total + part.length, 0) + (parts.length - 1) * previous.length;
          if (length > MAX_MESSAGE_TEXT) { await fail(errors.promptTooLong); return; }
          const prompt = parts.join(previous);
          if (!prompt.trim()) { member.prompt = prompt; await fail(errors.promptEmpty); return; }
          prompts.push(prompt);
        }
        current = step;
        members.forEach((member, offset) => { member.prompt = prompts[offset]; member.status = "running"; });
        active.set(workflow.id, members.length);
        if (!await write(workflow, run)) throw new Error();
        controllers = members.map(() => new AbortController());
        if (stopped) controllers.forEach((controller) => controller.abort());
        let failure: { step: WorkflowRunStep; error: string } | undefined;
        const settled = new Set<number>();
        const succeeded = new Set<number>();
        const cancelled = new Set<number>();
        const outcomes = await Promise.all(members.map(async (member, offset): Promise<Outcome> => {
          const signal = controllers[offset].signal;
          let abort!: () => void;
          const aborted = new Promise<void>((resolve) => { abort = resolve; });
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
          let outcome: Outcome;
          try {
            const resource = await Promise.race([checkRunResources(member, options.agents, options.projects), aborted]);
            if (signal.aborted) outcome = { error: errors.closedDuringRun };
            else if (resource) outcome = { error: errors.resource(S.schedules.reasons[resource], resource.startsWith("agent") ? member.agentId : member.projectId!) };
            else outcome = await send(workflow, run, member, index + offset, signal, closed);
          } catch { outcome = { error: S.schedules.reasons.failed }; }
          finally { signal.removeEventListener("abort", abort); }
          if (!stopped && "response" in outcome) succeeded.add(offset);
          settled.add(offset);
          if ("error" in outcome && !failure && !stopped) {
            failure = { step: member, error: outcome.error };
            controllers.forEach((controller, other) => {
              if (!settled.has(other)) { cancelled.add(other); controller.abort(); }
            });
          }
          return outcome;
        }));
        controllers = [];
        active.set(workflow.id, 1);
        members.forEach((member, offset) => {
          const outcome = outcomes[offset];
          if (succeeded.has(offset) && !cancelled.has(offset) && "response" in outcome) {
            member.response = outcome.response.slice(0, MAX_REPLY_TEXT); member.status = "done";
          }
        });
        if (stopped) { current = members.find((member) => member.status === "running") ?? step; await fail(errors.closedDuringRun); return; }
        if (failure) { current = failure.step; await fail(failure.error); return; }
        previous = parallelOutput(outcomes.map((outcome) => (outcome as { response: string }).response), index);
        finishIfComplete();
        if (run.status !== "done" && members.at(-1)!.pauseForReview) run.status = "paused";
        if (!await write(workflow, run)) throw new Error();
        if (run.status === "paused") return;
      }
    } catch {
      try { await fail(errors.storage); } catch { /* Startup recovery retries a run that could not be saved. */ }
    } finally { interruptions.delete(interrupt); controllers.forEach((controller) => controller.abort()); }
  }
  function start(workflow: SavedWorkflow, run: WorkflowRun): Promise<boolean> {
    active.set(workflow.id, 1);
    const started = write(workflow, run);
    const work = started.then(async (written) => { if (written) await execute(workflow, run); })
      .catch(() => {}).finally(() => { active.delete(workflow.id); pending.delete(work); });
    pending.add(work);
    return started;
  }
  async function withLatest<T>(id: string, action: (workflow: SavedWorkflow, latest: WorkflowRun | undefined) => Promise<T>): Promise<T | WorkflowRunFailure> {
    const saved = await options.workflows.get(id);
    if (stopped) return { ok: false, reason: "notRunning" };
    if (!saved) return { ok: false, reason: "notFound" };
    const workflow = structuredClone(saved);
    const latest = await options.workflows.latestRun(id);
    if (stopped) return { ok: false, reason: "notRunning" };
    return action(workflow, latest);
  }
  async function continueRun(id: string, runId: string): Promise<WorkflowControlResult> {
    return control(id, "notPaused", () => withLatest(id, async (workflow, latest): Promise<WorkflowControlResult> => {
      if (latest?.id !== runId || latest.status !== "paused") return { ok: false, reason: "notPaused" };
      if (slotsInUse() >= 2) return { ok: false, reason: "limit" };
      const run = structuredClone(latest);
      run.status = "running";
      return await start(workflow, run) ? { ok: true } : { ok: false, reason: "notFound" };
    }));
  }
  async function stopRun(id: string, runId: string): Promise<WorkflowControlResult> {
    return control(id, "notPaused", () => withLatest(id, async (workflow, latest): Promise<WorkflowControlResult> => {
      if (latest?.id !== runId || latest.status !== "paused") return { ok: false, reason: "notPaused" };
      const run = structuredClone(latest);
      for (const step of run.steps) if (step.status === "pending") step.status = "cancelled";
      run.status = "stopped"; run.finishedAt = new Date(now()).toISOString();
      return await write(workflow, run) ? { ok: true } : { ok: false, reason: "notFound" };
    }));
  }
  return {
    isRunning: (id: string) => active.has(id),
    async run(id: string): Promise<WorkflowRunResult> {
      return control(id, "alreadyRunning", () => withLatest(id, async (workflow, latest): Promise<WorkflowRunResult> => {
        if (latest?.status === "paused") return { ok: false, reason: "alreadyRunning" };
        if (slotsInUse() >= 2) return { ok: false, reason: "limit" };
        const run: WorkflowRun = { id: randomUUID(), startedAt: new Date(Math.max(now(), latest ? Date.parse(latest.startedAt) + 1 : -Infinity)).toISOString(), status: "running",
          steps: workflow.steps.map((step) => ({ stepId: step.id, agentId: step.agentId,
            ...(step.projectId ? { projectId: step.projectId } : {}), ...(step.pauseForReview ? { pauseForReview: true } : {}),
            ...(step.parallel ? { parallel: true } : {}),
            ...(step.condition ? { condition: structuredClone(step.condition) } : {}),
            prompt: step.prompt, status: "pending" })) };
        return await start(workflow, run) ? { ok: true, runId: run.id } : { ok: false, reason: "notFound" };
      }));
    },
    continue: continueRun,
    stopRun,
    stop(): Promise<void> {
      stopped = true;
      for (const close of interruptions) close();
      return Promise.allSettled([...pending]).then(() => {});
    },
  };
}
