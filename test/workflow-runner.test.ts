import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { S, scheduleDateTime } from "../src/strings.js";
import { MAX_MESSAGE_TEXT, MAX_REPLY_TEXT, type SessionEvent, type SessionSendResult } from "../src/sessions/session.js";
import type { SavedWorkflow, WorkflowRun } from "../src/workflows/workflow.js";
import { RUN_TIMEOUT_MS } from "../src/run-resources.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { workflowDate, workflowInput, workflowStep } from "./workflow-fixtures.js";

let root: string;
const engines: ReturnType<typeof createWorkflowRunner>[] = [];
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-workflow-runner-")); vi.useFakeTimers(); vi.setSystemTime(workflowDate); });
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  vi.useRealTimers(); vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true });
});
function fixture() {
  const saved: SavedWorkflow = { ...workflowInput({ steps: [
    workflowStep({ prompt: "Start {{output}} and {{output}}" }),
    workflowStep({ id: "two", prompt: "{{output}} then {{output}}", pauseForReview: true }),
    workflowStep({ id: "three", prompt: "Finish {{output}}" }),
  ] }), id: "review", createdAt: workflowDate, updatedAt: workflowDate };
  const items = new Map([[saved.id, saved]]);
  const writes: WorkflowRun[] = [];
  const workflows = {
    get: vi.fn(async (id: unknown) => items.get(id as string)),
    writeRun: vi.fn(async (_id: unknown, run: WorkflowRun, _createdAt: string) => { writes.push(structuredClone(run)); return true; }),
  };
  const callbacks: ((event: SessionEvent) => void)[] = [];
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(async (_id, _input, emit) => {
    callbacks.push(emit); const sessionId = `session-${callbacks.length}`;
    emit({ type: "started", sessionId: "temporary" });
    return { sessionId };
  });
  const agents = { get: vi.fn(async () => savedAgent()) };
  const projects = { get: vi.fn(async () => ({ id: "app", name: "App", type: "code" as const, localPath: root, additionalContext: "", contextFiles: [], agents: [], createdAt: workflowDate })) };
  const onRunChanged = vi.fn(); const onSessionEvent = vi.fn();
  const engine = createWorkflowRunner({ workflows, runner: { send }, agents, projects, now: () => Date.now(), onRunChanged, onSessionEvent }); engines.push(engine);
  const latest = () => writes.at(-1)!;
  const waitSend = async (count: number) => { await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(count), { interval: 1 }); };
  const waitEnd = async () => { await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 }); };
  const done = (index: number, response = "Reply") => callbacks[index]({ type: "done", sessionId: "temporary", message: { id: "reply", role: "agent", text: response, createdAt: workflowDate } });
  return { saved, items, workflows, writes, callbacks, send, agents, projects, onRunChanged, onSessionEvent, engine, latest, waitSend, waitEnd, done };
}
it("runs three normal sessions in order, substitutes literal output, ignores review pauses and persists every transition", async () => {
  const f = fixture();
  expect(await f.engine.run(f.saved.id)).toEqual({ ok: true, runId: expect.any(String) });
  expect(f.writes[0]).toMatchObject({ startedAt: workflowDate, status: "running", steps: [{ status: "pending" }, { status: "pending" }, { status: "pending" }] });
  await f.waitSend(1);
  expect(f.send.mock.calls[0]).toEqual([null, { agentId: "ada", projectId: undefined, text: "Start  and " }, expect.any(Function),
    { timeoutMs: RUN_TIMEOUT_MS, title: S.workflows.sessionTitle(f.saved.name, 1, 3, scheduleDateTime(workflowDate)) }]);
  f.done(0, "  $& $` $'\n{{output}}  "); await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "  $& $` $'\n{{output}}   then   $& $` $'\n{{output}}  " });
  f.done(1, "Second"); await f.waitSend(3);
  expect(f.send.mock.calls[2][1]).toMatchObject({ text: "Finish Second" });
  f.done(2, "Last"); await f.waitEnd();
  expect(f.latest()).toMatchObject({ status: "done", finishedAt: expect.any(String), steps: [
    { status: "done", sessionId: "session-1" }, { status: "done", sessionId: "session-2" }, { status: "done", response: "Last", sessionId: "session-3" },
  ] });
  expect(f.writes.map((run) => run.steps.map((step) => step.status).join(","))).toEqual([
    "pending,pending,pending", "running,pending,pending", "running,pending,pending", "done,pending,pending",
    "done,running,pending", "done,running,pending", "done,done,pending", "done,done,running", "done,done,running", "done,done,done",
  ]);
  expect(f.onRunChanged).toHaveBeenCalledTimes(f.writes.length);
  expect(f.onSessionEvent).toHaveBeenCalled();
  expect(f.writes.some((run) => run.steps.some((step) => step.sessionId === "temporary"))).toBe(false);
});
it("rejects an oversized substituted prompt before sending it and cancels the rest", async () => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1);
  f.done(0, "x".repeat(MAX_MESSAGE_TEXT)); await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest()).toMatchObject({ status: "failed", steps: [{ status: "done" }, { status: "failed", error: S.workflows.runErrors.promptTooLong }, { status: "cancelled", prompt: "Finish {{output}}" }] });
});
it.each([MAX_MESSAGE_TEXT, MAX_MESSAGE_TEXT + 1])("checks the substituted prompt boundary at %s characters", async (length) => {
  const f = fixture(); f.saved.steps[1].prompt = "{{output}}";
  await f.engine.run(f.saved.id); await f.waitSend(1); f.done(0, "x".repeat(length));
  if (length === MAX_MESSAGE_TEXT) {
    await f.waitSend(2); expect(f.send.mock.calls[1][1]).toMatchObject({ text: "x".repeat(MAX_MESSAGE_TEXT) });
    f.done(1); await f.waitSend(3); f.done(2); await f.waitEnd(); expect(f.latest().status).toBe("done");
  } else {
    await f.waitEnd(); expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.latest()).toMatchObject({ status: "failed", steps: [{ status: "done" },
      { status: "failed", error: S.workflows.runErrors.promptTooLong }, { status: "cancelled" }] });
  }
});
it("fails a first prompt made empty by substitution", async () => {
  const f = fixture(); f.saved.steps[0].prompt = "  {{output}}  "; await f.engine.run(f.saved.id); await f.waitEnd();
  expect(f.send).not.toHaveBeenCalled(); expect(f.latest().steps[0]).toMatchObject({ prompt: "    ", status: "failed", error: S.workflows.runErrors.promptEmpty });
});
it.each(["failed", "timeout", "busy", "notInstalled", "notConnected", "unsupported"] as const)("maps %s on step two and cancels step three", async (code) => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1); f.done(0); await f.waitSend(2);
  f.callbacks[1]({ type: "error", sessionId: "temporary", code }); await f.waitEnd();
  expect(f.latest()).toMatchObject({ status: "failed", steps: [{ status: "done" }, { status: "failed", error: S.schedules.reasons[code === "busy" ? "failed" : code] }, { status: "cancelled" }] });
});
it.each(["agent", "project"] as const)("checks for a deleted %s before each step", async (resource) => {
  const f = fixture(); f.saved.steps[1].projectId = "app";
  await f.engine.run(f.saved.id); await f.waitSend(1);
  if (resource === "agent") f.agents.get.mockResolvedValue(undefined!); else f.projects.get.mockResolvedValue(undefined!);
  f.done(0); await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest().steps[1].error).toBe(S.workflows.runErrors.resource(S.schedules.reasons[resource === "agent" ? "agentDeleted" : "projectDeleted"], resource === "agent" ? "ada" : "app"));
});
it.each(["missing", "file", "relative", "timeout"])("fails an unreachable project folder: %s", async (kind) => {
  const f = fixture(); f.saved.steps[0].projectId = "app";
  if (kind === "timeout") vi.spyOn(fs, "stat").mockImplementation(() => new Promise(() => {}));
  else {
    const localPath = kind === "relative" ? "relative" : join(root, kind);
    if (kind === "file") await fs.writeFile(localPath, "file");
    f.projects.get.mockResolvedValue({ ...await f.projects.get(), localPath });
  }
  await f.engine.run(f.saved.id);
  if (kind === "timeout") { await vi.waitFor(() => expect(fs.stat).toHaveBeenCalled(), { interval: 1 }); await vi.advanceTimersByTimeAsync(5_000); }
  await f.waitEnd(); expect(f.send).not.toHaveBeenCalled();
  expect(f.latest().steps[0].error).toBe(S.workflows.runErrors.resource(S.schedules.reasons[kind === "timeout" ? "projectUnreachable" : "projectUnavailable"], "app"));
});
it("enforces one run per workflow and two total even with simultaneous requests, then releases slots", async () => {
  const f = fixture(); for (const id of ["second", "third"]) f.items.set(id, { ...f.saved, id });
  const results = await Promise.all([f.engine.run("review"), f.engine.run("review"), f.engine.run("second"), f.engine.run("third")]);
  expect(results).toEqual([{ ok: true, runId: expect.any(String) }, { ok: false, reason: "alreadyRunning" }, { ok: true, runId: expect.any(String) }, { ok: false, reason: "limit" }]);
  expect(await f.engine.run("missing")).toEqual({ ok: false, reason: "notFound" });
  await f.waitSend(2); f.callbacks[0]({ type: "error", code: "failed", sessionId: "session-1" }); await f.waitEnd();
  expect(await f.engine.run("third")).toMatchObject({ ok: true });
  await f.engine.stop(); expect(await f.engine.run("review")).toEqual({ ok: false, reason: "notRunning" });
});
it("keeps the workflow snapshot when edits change later steps and the title", async () => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1);
  const original = f.saved.name; f.saved.name = "Edited"; f.saved.steps[1].prompt = "Different"; f.saved.steps[1].agentId = "new-agent";
  f.done(0); await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Reply then Reply", agentId: "ada" });
  expect(f.send.mock.calls[1][3]?.title).toContain(original);
});
it("buffers a synchronous done event until send confirms the saved session and caps stored replies", async () => {
  const f = fixture(); f.saved.steps = [f.saved.steps[0]];
  const sending = deferred<SessionSendResult>();
  f.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({ type: "done", sessionId: "temporary", message: { id: "reply", role: "agent", text: "x".repeat(MAX_REPLY_TEXT + 1), createdAt: workflowDate } });
    return sending.promise;
  });
  await f.engine.run(f.saved.id); await f.waitSend(1);
  expect(f.latest().steps[0].sessionId).toBeUndefined();
  sending.resolve({ sessionId: "saved-session" }); await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({ status: "done", sessionId: "saved-session", response: "x".repeat(MAX_REPLY_TEXT) });
});
it("never stores temporary ids when setup returns unsupported", async () => {
  const f = fixture(); f.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({ type: "error", sessionId: "temporary", code: "failed" }); return { error: "unsupported" };
  });
  await f.engine.run(f.saved.id); await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({ status: "failed", error: S.schedules.reasons.unsupported });
  expect(f.latest().steps[0].sessionId).toBeUndefined();
});
it("stops active steps with the closed message and ignores late terminal events", async () => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1); await f.engine.stop();
  expect(f.latest()).toMatchObject({ status: "failed", steps: [{ status: "failed", error: S.workflows.runErrors.closedDuringRun, sessionId: "session-1" }, { status: "cancelled" }, { status: "cancelled" }] });
  const count = f.writes.length; f.done(0); await vi.advanceTimersByTimeAsync(1); expect(f.writes).toHaveLength(count);
});
it("stops during resource checks without waiting for a stuck read", async () => {
  const f = fixture(); f.agents.get.mockImplementation(() => new Promise(() => {}));
  await f.engine.run(f.saved.id); await f.engine.stop();
  expect(f.send).not.toHaveBeenCalled(); expect(f.latest().steps[0].error).toBe(S.workflows.runErrors.closedDuringRun);
});
it("stops during setup after confirming the saved id", async () => {
  const f = fixture(); const sending = deferred<SessionSendResult>(); f.send.mockImplementationOnce(() => sending.promise);
  await f.engine.run(f.saved.id); await f.waitSend(1); const stopped = f.engine.stop(); sending.resolve({ sessionId: "confirmed" }); await stopped;
  expect(f.latest().steps[0]).toMatchObject({ sessionId: "confirmed", status: "failed", error: S.workflows.runErrors.closedDuringRun });
});
it("never sends if the initial run file cannot be saved", async () => {
  const f = fixture(); f.workflows.writeRun.mockRejectedValueOnce(new Error("disk"));
  await expect(f.engine.run(f.saved.id)).rejects.toThrow(); await f.waitEnd(); expect(f.send).not.toHaveBeenCalled();
});
it("isolates renderer exceptions and saves the run", async () => {
  const f = fixture(); f.onRunChanged.mockImplementation(() => { throw new Error(); }); f.onSessionEvent.mockImplementation(() => { throw new Error(); });
  await f.engine.run(f.saved.id); await f.waitSend(1); await f.engine.stop(); expect(f.latest().status).toBe("failed");
});
it("fails a rejected send without retaining setup ids or exposing internal errors", async () => {
  const f = fixture(); f.send.mockRejectedValueOnce(new Error("private filesystem path"));
  await f.engine.run(f.saved.id); await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({ status: "failed", error: S.schedules.reasons.failed }); expect(f.latest().steps[0].sessionId).toBeUndefined();
});
it.each(["done", "failed", "timeout"] as const)("keeps the slot after a session-id save failure until %s, then saves the outcome", async (outcome) => {
  const f = fixture(); f.saved.steps = [f.saved.steps[0]];
  const write = f.workflows.writeRun.getMockImplementation()!; let rejected = false;
  f.workflows.writeRun.mockImplementation(async (...args) => {
    if (!rejected && args[1].steps[0].sessionId) { rejected = true; throw new Error("disk"); }
    return write(...args);
  });
  await f.engine.run(f.saved.id); await f.waitSend(1);
  await vi.waitFor(() => expect(rejected).toBe(true), { interval: 1 }); await vi.advanceTimersByTimeAsync(1);
  expect(f.engine.isRunning(f.saved.id)).toBe(true);
  expect(await f.engine.run(f.saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
  if (outcome === "done") f.done(0, "Finished");
  else f.callbacks[0]({ type: "error", code: outcome, sessionId: "session-1" });
  await f.waitEnd();
  expect(f.latest()).toMatchObject({ status: outcome === "done" ? "done" : "failed", steps: [{
    sessionId: "session-1", status: outcome === "done" ? "done" : "failed",
    ...(outcome === "done" ? { response: "Finished" } : { error: S.schedules.reasons[outcome] }),
  }] });
});
it("stops if a transition cannot be saved and retries a failed run record", async () => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1);
  await vi.waitFor(() => expect(f.writes).toHaveLength(3), { interval: 1 });
  f.workflows.writeRun.mockRejectedValueOnce(new Error("disk")); f.done(0); await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest()).toMatchObject({ status: "failed", steps: [{ status: "failed", error: S.workflows.runErrors.storage }, { status: "cancelled" }, { status: "cancelled" }] });
});
it("waits for a shutdown record to be saved before stop resolves", async () => {
  const f = fixture(); await f.engine.run(f.saved.id); await f.waitSend(1);
  await vi.waitFor(() => expect(f.writes).toHaveLength(3), { interval: 1 });
  const writing = deferred(); const saved = deferred();
  f.workflows.writeRun.mockImplementationOnce(async (_id, run) => { writing.resolve(); await saved.promise; f.writes.push(structuredClone(run)); return true; });
  let stopped = false; const stopping = f.engine.stop().then(() => { stopped = true; }); await writing.promise;
  expect(stopped).toBe(false); expect(f.engine.isRunning(f.saved.id)).toBe(true);
  saved.resolve(); await stopping; expect(f.latest().steps[0].error).toBe(S.workflows.runErrors.closedDuringRun);
});
