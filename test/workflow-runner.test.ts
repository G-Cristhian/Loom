import fs from "node:fs/promises";
import vm from "node:vm";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { StorageError } from "../src/storage-result.js";
import { S, scheduleDateTime } from "../src/strings.js";
import {
  MAX_MESSAGE_TEXT,
  MAX_REPLY_TEXT,
  type SessionEvent,
  type SessionSendResult,
} from "../src/sessions/session.js";
import type { SavedWorkflow, WorkflowRun } from "../src/workflows/workflow.js";
import { RUN_TIMEOUT_MS } from "../src/turn-timeouts.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import {
  workflowCondition,
  workflowDate,
  workflowInput,
  workflowRun,
  workflowStep,
} from "./workflow-fixtures.js";
import { normalizeWorkflowRun } from "../src/workflows/workflow-run-validation.js";

let root: string;
const producedRuns: WorkflowRun[][] = [];
const engines: ReturnType<typeof createWorkflowRunner>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-workflow-runner-"));
  vi.useFakeTimers();
  vi.setSystemTime(workflowDate);
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
  for (const runs of producedRuns.splice(0))
    for (const run of runs) expect(normalizeWorkflowRun(run)).toEqual(run);
});
function fixture(held?: Parameters<typeof createWorkflowRunner>[0]["held"]) {
  const saved: SavedWorkflow = {
    ...workflowInput({
      steps: [
        workflowStep({ prompt: "Start {{output}} and {{output}}" }),
        workflowStep({ id: "two", prompt: "{{output}} then {{output}}" }),
        workflowStep({ id: "three", prompt: "Finish {{output}}" }),
      ],
    }),
    id: "review",
    createdAt: workflowDate,
    updatedAt: workflowDate,
  };
  const items = new Map([[saved.id, saved]]);
  const writes: WorkflowRun[] = [];
  producedRuns.push(writes);
  const runs = new Map<string, WorkflowRun>();
  const workflows = {
    latestRun: vi.fn(async (id: unknown) =>
      runs.has(id as string) ? structuredClone(runs.get(id as string)!) : undefined,
    ),
    get: vi.fn(async (id: unknown) => items.get(id as string)),
    writeRun: vi.fn(async (_id: unknown, run: WorkflowRun, _createdAt: string) => {
      writes.push(structuredClone(run));
      runs.set(_id as string, structuredClone(run));
      return true;
    }),
  };
  const callbacks: ((event: SessionEvent) => void)[] = [];
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, emit, call) => {
      callbacks.push(emit);
      const sessionId = `session-${callbacks.length}`;
      call?.signal?.addEventListener(
        "abort",
        () => {
          emit({ type: "error", sessionId, code: "failed" });
        },
        { once: true },
      );
      emit({ type: "started", sessionId: "temporary" });
      return { sessionId };
    },
  );
  const agents = { get: vi.fn(async () => savedAgent()) };
  const projects = {
    get: vi.fn(async () => ({
      id: "app",
      name: "App",
      type: "code" as const,
      localPath: root,
      additionalContext: "",
      contextFiles: [],
      agents: [],
      createdAt: workflowDate,
    })),
  };
  const onRunChanged = vi.fn();
  const onSessionEvent = vi.fn();
  const engine = createWorkflowRunner({
    workflows,
    runner: { send },
    agents,
    projects,
    held,
    now: () => Date.now(),
    onRunChanged,
    onSessionEvent,
  });
  engines.push(engine);
  const latest = () => writes.at(-1)!;
  const waitSend = async (count: number) => {
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(count), { interval: 1 });
  };
  const waitEnd = async () => {
    await vi.waitFor(() => expect(engine.isRunning(saved.id)).toBe(false), { interval: 1 });
  };
  const done = (index: number, response = "Reply") =>
    callbacks[index]({
      type: "done",
      sessionId: "temporary",
      message: { id: "reply", role: "agent", text: response, createdAt: workflowDate },
    });
  return {
    saved,
    items,
    workflows,
    runs,
    writes,
    callbacks,
    send,
    agents,
    projects,
    onRunChanged,
    onSessionEvent,
    engine,
    latest,
    waitSend,
    waitEnd,
    done,
  };
}
it("runs three normal sessions in order, substitutes literal output, persists every transition", async () => {
  const f = fixture();
  expect(await f.engine.run(f.saved.id)).toEqual({ ok: true, runId: expect.any(String) });
  expect(f.writes[0]).toMatchObject({
    startedAt: workflowDate,
    status: "running",
    steps: [{ status: "pending" }, { status: "pending" }, { status: "pending" }],
  });
  await f.waitSend(1);
  expect(f.send.mock.calls[0]).toEqual([
    null,
    { agentId: "ada", projectId: undefined, text: "Start  and " },
    expect.any(Function),
    {
      timeoutMs: RUN_TIMEOUT_MS,
      signal: expect.any(AbortSignal),
      title: S.workflows.sessionTitle(f.saved.name, 1, 3, scheduleDateTime(workflowDate)),
    },
  ]);
  f.done(0, "  $& $` $'\n{{output}}  ");
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({
    text: "  $& $` $'\n{{output}}   then   $& $` $'\n{{output}}  ",
  });
  f.done(1, "Second");
  await f.waitSend(3);
  expect(f.send.mock.calls[2][1]).toMatchObject({ text: "Finish Second" });
  f.done(2, "Last");
  await f.waitEnd();
  expect(f.latest()).toMatchObject({
    status: "done",
    finishedAt: expect.any(String),
    steps: [
      { status: "done", sessionId: "session-1" },
      { status: "done", sessionId: "session-2" },
      { status: "done", response: "Last", sessionId: "session-3" },
    ],
  });
  expect(f.writes.map((run) => run.steps.map((step) => step.status).join(","))).toEqual([
    "pending,pending,pending",
    "running,pending,pending",
    "running,pending,pending",
    "done,pending,pending",
    "done,running,pending",
    "done,running,pending",
    "done,done,pending",
    "done,done,running",
    "done,done,running",
    "done,done,done",
  ]);
  expect(f.onRunChanged).toHaveBeenCalledTimes(f.writes.length);
  expect(f.onSessionEvent).toHaveBeenCalled();
  expect(f.writes.some((run) => run.steps.some((step) => step.sessionId === "temporary"))).toBe(
    false,
  );
});
it("rejects an oversized substituted prompt before sending it and cancels the rest", async () => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "x".repeat(MAX_MESSAGE_TEXT));
  await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "done" },
      { status: "failed", error: S.workflows.runErrors.promptTooLong },
      { status: "cancelled", prompt: "Finish {{output}}" },
    ],
  });
});
it.each([MAX_MESSAGE_TEXT, MAX_MESSAGE_TEXT + 1])(
  "checks the substituted prompt boundary at %s characters",
  async (length) => {
    const f = fixture();
    f.saved.steps[1].prompt = "{{output}}";
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, "x".repeat(length));
    if (length === MAX_MESSAGE_TEXT) {
      await f.waitSend(2);
      expect(f.send.mock.calls[1][1]).toMatchObject({ text: "x".repeat(MAX_MESSAGE_TEXT) });
      f.done(1);
      await f.waitSend(3);
      f.done(2);
      await f.waitEnd();
      expect(f.latest().status).toBe("done");
    } else {
      await f.waitEnd();
      expect(f.send).toHaveBeenCalledTimes(1);
      expect(f.latest()).toMatchObject({
        status: "failed",
        steps: [
          { status: "done" },
          { status: "failed", error: S.workflows.runErrors.promptTooLong },
          { status: "cancelled" },
        ],
      });
    }
  },
);
it("fails a first prompt made empty by substitution", async () => {
  const f = fixture();
  f.saved.steps[0].prompt = "  {{output}}  ";
  await f.engine.run(f.saved.id);
  await f.waitEnd();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.latest().steps[0]).toMatchObject({
    prompt: "    ",
    status: "failed",
    error: S.workflows.runErrors.promptEmpty,
  });
});
it.each([
  "failed",
  "timeout",
  "busy",
  "notInstalled",
  "notConnected",
  "unsupported",
  "projectFolderUnavailable",
] as const)("maps %s on step two and cancels step three", async (code) => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0);
  await f.waitSend(2);
  f.callbacks[1]({ type: "error", sessionId: "temporary", code });
  await f.waitEnd();
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "done" },
      {
        status: "failed",
        error:
          S.schedules.reasons[
            code === "busy"
              ? "failed"
              : code === "projectFolderUnavailable"
                ? "projectUnavailable"
                : code
          ],
      },
      { status: "cancelled" },
    ],
  });
});
it.each(["agent", "project"] as const)(
  "checks for a deleted %s before each step",
  async (resource) => {
    const f = fixture();
    f.saved.steps[1].projectId = "app";
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    if (resource === "agent") f.agents.get.mockResolvedValue(undefined!);
    else f.projects.get.mockResolvedValue(undefined!);
    f.done(0);
    await f.waitEnd();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.latest().steps[1].error).toBe(
      S.workflows.runErrors.resource(
        S.schedules.reasons[resource === "agent" ? "agentDeleted" : "projectDeleted"],
        resource === "agent" ? "ada" : "app",
      ),
    );
  },
);
it.each(["missing", "file", "relative", "timeout"])(
  "fails an unreachable project folder: %s",
  async (kind) => {
    const f = fixture();
    f.saved.steps[0].projectId = "app";
    if (kind === "timeout") vi.spyOn(fs, "stat").mockImplementation(() => new Promise(() => {}));
    else {
      const localPath = kind === "relative" ? "relative" : join(root, kind);
      if (kind === "file") await fs.writeFile(localPath, "file");
      f.projects.get.mockResolvedValue({ ...(await f.projects.get()), localPath });
    }
    await f.engine.run(f.saved.id);
    if (kind === "timeout") {
      await vi.waitFor(() => expect(fs.stat).toHaveBeenCalled(), { interval: 1 });
      await vi.advanceTimersByTimeAsync(5_000);
    }
    await f.waitEnd();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.latest().steps[0].error).toBe(
      S.workflows.runErrors.resource(
        S.schedules.reasons[kind === "timeout" ? "projectUnreachable" : "projectUnavailable"],
        "app",
      ),
    );
  },
);
it("enforces one run per workflow and two total even with simultaneous requests, then releases slots", async () => {
  const f = fixture();
  for (const id of ["second", "third"]) f.items.set(id, { ...f.saved, id });
  const results = await Promise.all([
    f.engine.run("review"),
    f.engine.run("review"),
    f.engine.run("second"),
    f.engine.run("third"),
  ]);
  expect(results).toEqual([
    { ok: true, runId: expect.any(String) },
    { ok: false, reason: "alreadyRunning" },
    { ok: true, runId: expect.any(String) },
    { ok: false, reason: "limit" },
  ]);
  expect(await f.engine.run("missing")).toEqual({ ok: false, reason: "notFound" });
  await f.waitSend(2);
  f.callbacks[0]({ type: "error", code: "failed", sessionId: "session-1" });
  await f.waitEnd();
  expect(await f.engine.run("third")).toMatchObject({ ok: true });
  await f.engine.stop();
  expect(await f.engine.run("review")).toEqual({ ok: false, reason: "notRunning" });
});
it("keeps the workflow snapshot when edits change later steps and the title", async () => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  const original = f.saved.name;
  f.saved.name = "Edited";
  f.saved.steps[1].prompt = "Different";
  f.saved.steps[1].agentId = "new-agent";
  f.done(0);
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Reply then Reply", agentId: "ada" });
  expect(f.send.mock.calls[1][3]?.title).toContain(original);
});
it("buffers a synchronous done event until send confirms the saved session and caps stored replies", async () => {
  const f = fixture();
  f.saved.steps = [f.saved.steps[0]];
  const sending = deferred<SessionSendResult>();
  f.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({
      type: "done",
      sessionId: "temporary",
      message: {
        id: "reply",
        role: "agent",
        text: "x".repeat(MAX_REPLY_TEXT + 1),
        createdAt: workflowDate,
      },
    });
    return sending.promise;
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  expect(f.latest().steps[0].sessionId).toBeUndefined();
  sending.resolve({ sessionId: "saved-session" });
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({
    status: "done",
    sessionId: "saved-session",
    response: "x".repeat(MAX_REPLY_TEXT),
  });
});
it("never stores temporary ids when setup returns unsupported", async () => {
  const f = fixture();
  f.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({ type: "error", sessionId: "temporary", code: "failed" });
    return { error: "unsupported" };
  });
  await f.engine.run(f.saved.id);
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({
    status: "failed",
    error: S.schedules.reasons.unsupported,
  });
  expect(f.latest().steps[0].sessionId).toBeUndefined();
});
it("stops active steps with the closed message and ignores late terminal events", async () => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  await f.engine.stop();
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "failed", error: S.workflows.runErrors.closedDuringRun, sessionId: "session-1" },
      { status: "cancelled" },
      { status: "cancelled" },
    ],
  });
  const count = f.writes.length;
  f.done(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.writes).toHaveLength(count);
});
it("stops during resource checks without waiting for a stuck read", async () => {
  const f = fixture();
  f.agents.get.mockImplementation(() => new Promise(() => {}));
  await f.engine.run(f.saved.id);
  await f.engine.stop();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.latest().steps[0].error).toBe(S.workflows.runErrors.closedDuringRun);
});
it("stops during setup after confirming the saved id", async () => {
  const f = fixture();
  const sending = deferred<SessionSendResult>();
  f.send.mockImplementationOnce(() => sending.promise);
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  const stopped = f.engine.stop();
  sending.resolve({ sessionId: "confirmed" });
  await stopped;
  expect(f.latest().steps[0]).toMatchObject({
    sessionId: "confirmed",
    status: "failed",
    error: S.workflows.runErrors.closedDuringRun,
  });
});
it("never sends if the initial run file cannot be saved", async () => {
  const f = fixture();
  f.workflows.writeRun.mockRejectedValueOnce(new Error("disk"));
  await expect(f.engine.run(f.saved.id)).rejects.toThrow();
  await f.waitEnd();
  expect(f.send).not.toHaveBeenCalled();
});
it("isolates renderer exceptions and saves the run", async () => {
  const f = fixture();
  f.onRunChanged.mockImplementation(() => {
    throw new Error();
  });
  f.onSessionEvent.mockImplementation(() => {
    throw new Error();
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  await f.engine.stop();
  expect(f.latest().status).toBe("failed");
});
it("fails a rejected send without retaining setup ids or exposing internal errors", async () => {
  const f = fixture();
  f.send.mockRejectedValueOnce(new Error("private filesystem path"));
  await f.engine.run(f.saved.id);
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({
    status: "failed",
    error: S.schedules.reasons.failed,
  });
  expect(f.latest().steps[0].sessionId).toBeUndefined();
});
it.each(["done", "failed", "timeout"] as const)(
  "keeps the slot after a session-id save failure until %s, then saves the outcome",
  async (outcome) => {
    const f = fixture();
    f.saved.steps = [f.saved.steps[0]];
    const write = f.workflows.writeRun.getMockImplementation()!;
    let rejected = false;
    f.workflows.writeRun.mockImplementation(async (...args) => {
      if (!rejected && args[1].steps[0].sessionId) {
        rejected = true;
        throw new Error("disk");
      }
      return write(...args);
    });
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    await vi.waitFor(() => expect(rejected).toBe(true), { interval: 1 });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.engine.isRunning(f.saved.id)).toBe(true);
    expect(await f.engine.run(f.saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
    if (outcome === "done") f.done(0, "Finished");
    else f.callbacks[0]({ type: "error", code: outcome, sessionId: "session-1" });
    await f.waitEnd();
    expect(f.latest()).toMatchObject({
      status: outcome === "done" ? "done" : "failed",
      steps: [
        {
          sessionId: "session-1",
          status: outcome === "done" ? "done" : "failed",
          ...(outcome === "done"
            ? { response: "Finished" }
            : { error: S.schedules.reasons[outcome] }),
        },
      ],
    });
  },
);
it("stops if a transition cannot be saved and retries a failed run record", async () => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  await vi.waitFor(() => expect(f.writes).toHaveLength(3), { interval: 1 });
  f.workflows.writeRun.mockRejectedValueOnce(new Error("disk"));
  f.done(0);
  await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "failed", error: S.workflows.runErrors.storage },
      { status: "cancelled" },
      { status: "cancelled" },
    ],
  });
});
it("waits for a shutdown record to be saved before stop resolves", async () => {
  const f = fixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  await vi.waitFor(() => expect(f.writes).toHaveLength(3), { interval: 1 });
  const writing = deferred();
  const saved = deferred();
  f.workflows.writeRun.mockImplementationOnce(async (_id, run) => {
    writing.resolve();
    await saved.promise;
    f.writes.push(structuredClone(run));
    return true;
  });
  let stopped = false;
  const stopping = f.engine.stop().then(() => {
    stopped = true;
  });
  await writing.promise;
  expect(stopped).toBe(false);
  expect(f.engine.isRunning(f.saved.id)).toBe(true);
  saved.resolve();
  await stopping;
  expect(f.latest().steps[0].error).toBe(S.workflows.runErrors.closedDuringRun);
});

async function pausedFixture() {
  const f = fixture();
  f.saved.steps[0].pauseForReview = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "  First\nreply  ");
  await f.waitEnd();
  expect(f.latest().status).toBe("paused");
  return f;
}
it("pauses after a flagged step, saves its reply and releases the slot for two other workflows", async () => {
  const f = await pausedFixture();
  expect(f.latest()).toMatchObject({
    status: "paused",
    steps: [
      {
        status: "done",
        pauseForReview: true,
        response: "  First\nreply  ",
        sessionId: "session-1",
      },
      { status: "pending", prompt: "{{output}} then {{output}}" },
      { status: "pending" },
    ],
  });
  expect(f.latest()).not.toHaveProperty("finishedAt");
  expect(f.latest().steps[1]).not.toHaveProperty("pauseForReview");
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.onRunChanged).toHaveBeenLastCalledWith({ workflowId: f.saved.id, run: f.latest() });
  expect(await f.engine.run(f.saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
  for (const id of ["second", "third"]) f.items.set(id, { ...f.saved, id });
  expect(await f.engine.run("second")).toMatchObject({ ok: true });
  expect(await f.engine.run("third")).toMatchObject({ ok: true });
  await f.waitSend(3);
  const paused = structuredClone(f.runs.get(f.saved.id));
  expect(await f.engine.continue(f.saved.id, paused!.id)).toEqual({ ok: false, reason: "limit" });
  expect(f.runs.get(f.saved.id)).toEqual(paused);
  expect(f.send).toHaveBeenCalledTimes(3);
  expect(await f.engine.stopRun(f.saved.id, paused!.id)).toEqual({ ok: true });
  expect(f.engine.isRunning("second")).toBe(true);
  expect(f.engine.isRunning("third")).toBe(true);
});
it("continues using the saved reply, pauses again and finishes a flagged last step", async () => {
  const f = fixture();
  for (const step of f.saved.steps) step.pauseForReview = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "First");
  await f.waitEnd();
  const runId = f.latest().id;
  expect(await f.engine.continue(f.saved.id, runId)).toEqual({ ok: true });
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "First then First" });
  f.done(1, "Second");
  await f.waitEnd();
  expect(f.latest()).toMatchObject({
    status: "paused",
    steps: [{ status: "done" }, { status: "done", response: "Second" }, { status: "pending" }],
  });
  expect(await f.engine.continue(f.saved.id, runId)).toEqual({ ok: true });
  await f.waitSend(3);
  expect(f.send.mock.calls[2][1]).toMatchObject({ text: "Finish Second" });
  f.done(2, "Last");
  await f.waitEnd();
  expect(f.latest()).toMatchObject({ id: runId, status: "done", finishedAt: expect.any(String) });
});
it("continues after a limit refusal once another workflow finishes", async () => {
  const f = await pausedFixture();
  const paused = structuredClone(f.latest());
  for (const id of ["second", "third"])
    f.items.set(id, { ...f.saved, id, steps: [workflowStep({ prompt: "Finish" })] });
  await f.engine.run("second");
  await f.engine.run("third");
  await f.waitSend(3);
  expect(await f.engine.continue(f.saved.id, paused.id)).toEqual({ ok: false, reason: "limit" });
  expect(f.runs.get(f.saved.id)).toEqual(paused);
  f.done(1);
  await vi.waitFor(() => expect(f.engine.isRunning("second")).toBe(false), { interval: 1 });
  expect(f.runs.get("second")?.status).toBe("done");
  expect(await f.engine.continue(f.saved.id, paused.id)).toEqual({ ok: true });
  await f.waitSend(4);
  expect(f.send.mock.calls[3][1]).toMatchObject({ text: "  First\nreply   then   First\nreply  " });
  expect(f.engine.isRunning("third")).toBe(true);
});
it("finishes a single flagged step without pausing", async () => {
  const f = fixture();
  f.saved.steps = [workflowStep({ pauseForReview: true })];
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
  expect(f.writes.some((run) => run.status === "paused")).toBe(false);
});
it("never pauses after a failed flagged step", async () => {
  const f = fixture();
  f.saved.steps[0].pauseForReview = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.callbacks[0]({ type: "error", code: "failed", sessionId: "session-1" });
  await f.waitEnd();
  expect(f.latest().status).toBe("failed");
  expect(f.writes.some((run) => run.status === "paused")).toBe(false);
});
it("stops a paused run, cancels the rest, emits the saved result and allows a new run", async () => {
  const f = await pausedFixture();
  const paused = structuredClone(f.latest());
  expect(await f.engine.stopRun(f.saved.id, paused.id)).toEqual({ ok: true });
  expect(f.latest()).toMatchObject({
    status: "stopped",
    finishedAt: expect.any(String),
    steps: [paused.steps[0], { status: "cancelled" }, { status: "cancelled" }],
  });
  expect(f.onRunChanged).toHaveBeenLastCalledWith({ workflowId: f.saved.id, run: f.latest() });
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(await f.engine.continue(f.saved.id, paused.id)).toEqual({
    ok: false,
    reason: "notPaused",
  });
  expect(await f.engine.stopRun(f.saved.id, paused.id)).toEqual({ ok: false, reason: "notPaused" });
  expect(await f.engine.run(f.saved.id)).toMatchObject({ ok: true });
  await f.waitSend(2);
});
it("lets only one double Continue start the next session", async () => {
  const f = await pausedFixture();
  const runId = f.latest().id;
  expect(
    await Promise.all([f.engine.continue(f.saved.id, runId), f.engine.continue(f.saved.id, runId)]),
  ).toEqual([{ ok: true }, { ok: false, reason: "notPaused" }]);
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "  First\nreply   then   First\nreply  " });
  f.done(1);
  await f.waitSend(3);
  f.done(2);
  await f.waitEnd();
});
it.each(["continue"] as const)(
  "refuses %s for running, done, missing and older runs",
  async (method) => {
    const f = fixture();
    f.saved.steps = [f.saved.steps[0]];
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    const id = f.latest().id;
    expect(await f.engine[method](f.saved.id, id)).toEqual({ ok: false, reason: "notPaused" });
    f.done(0);
    await f.waitEnd();
    expect(await f.engine[method](f.saved.id, id)).toEqual({ ok: false, reason: "notPaused" });
    expect(await f.engine[method](f.saved.id, "missing-run")).toEqual({
      ok: false,
      reason: "notPaused",
    });
    expect(await f.engine[method]("missing", id)).toEqual({ ok: false, reason: "notFound" });
    f.workflows.latestRun.mockResolvedValueOnce({ ...f.latest(), id: "newer" });
    expect(await f.engine[method](f.saved.id, id)).toEqual({ ok: false, reason: "notPaused" });
  },
);
it("continues with the run snapshot after workflow edits replace prompts, agents, projects and pause flags", async () => {
  const f = fixture();
  f.saved.steps[0].pauseForReview = true;
  f.saved.steps[1].pauseForReview = true;
  f.saved.steps[1].projectId = "app";
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Original");
  await f.waitEnd();
  const runId = f.latest().id;
  f.saved.steps = [
    workflowStep({ agentId: "new-agent", projectId: "new-project", prompt: "Changed" }),
  ];
  expect(await f.engine.continue(f.saved.id, runId)).toEqual({ ok: true });
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toEqual({
    agentId: "ada",
    projectId: "app",
    text: "Original then Original",
  });
  f.done(1);
  await f.waitEnd();
  expect(f.latest().status).toBe("paused");
  expect(f.latest().steps[2].prompt).toBe("Finish {{output}}");
});
it.each(["agent", "project", "folder"] as const)(
  "checks the next step's %s again on Continue",
  async (resource) => {
    const f = fixture();
    f.saved.steps[0].pauseForReview = true;
    f.saved.steps[1].projectId = "app";
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0);
    await f.waitEnd();
    if (resource === "agent") f.agents.get.mockResolvedValue(undefined!);
    else if (resource === "project") f.projects.get.mockResolvedValue(undefined!);
    else
      f.projects.get.mockResolvedValue({
        ...(await f.projects.get()),
        localPath: join(root, "missing"),
      });
    expect(await f.engine.continue(f.saved.id, f.latest().id)).toEqual({ ok: true });
    await f.waitEnd();
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.latest()).toMatchObject({
      status: "failed",
      steps: [{ status: "done" }, { status: "failed" }, { status: "cancelled" }],
    });
    const reason =
      resource === "agent"
        ? "agentDeleted"
        : resource === "project"
          ? "projectDeleted"
          : "projectUnavailable";
    expect(f.latest().steps[1].error).toBe(
      S.workflows.runErrors.resource(
        S.schedules.reasons[reason],
        resource === "agent" ? "ada" : "app",
      ),
    );
  },
);
it("applies the prompt length and session timeout limits after Continue", async () => {
  const f = fixture();
  f.saved.steps[0].pauseForReview = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "x".repeat(MAX_MESSAGE_TEXT));
  await f.waitEnd();
  await f.engine.continue(f.saved.id, f.latest().id);
  await f.waitEnd();
  expect(f.latest().steps[1]).toMatchObject({
    status: "failed",
    error: S.workflows.runErrors.promptTooLong,
  });
  expect(f.send).toHaveBeenCalledTimes(1);
  const g = await pausedFixture();
  await g.engine.continue(g.saved.id, g.latest().id);
  await g.waitSend(2);
  expect(g.send.mock.calls[1][3]?.timeoutMs).toBe(RUN_TIMEOUT_MS);
});
it("leaves paused runs unchanged at quit and refuses subsequent controls", async () => {
  const f = await pausedFixture();
  const paused = structuredClone(f.latest());
  const count = f.writes.length;
  await f.engine.stop();
  expect(f.writes).toHaveLength(count);
  expect(f.latest()).toEqual(paused);
  expect(await f.engine.continue(f.saved.id, paused.id)).toEqual({
    ok: false,
    reason: "notRunning",
  });
  expect(await f.engine.stopRun(f.saved.id, paused.id)).toEqual({
    ok: false,
    reason: "notRunning",
  });
});
it.each(["continue", "stopRun"] as const)(
  "keeps the pause when %s cannot save, then allows a retry",
  async (method) => {
    const f = await pausedFixture();
    const paused = structuredClone(f.latest());
    f.workflows.writeRun.mockRejectedValueOnce(new Error("disk"));
    await expect(f.engine[method](f.saved.id, paused.id)).rejects.toThrow();
    await f.waitEnd();
    expect(f.latest()).toEqual(paused);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(await f.engine[method](f.saved.id, paused.id)).toEqual({ ok: true });
  },
);
it("rejects Stop and Run during a pending Continue without overwriting progress", async () => {
  const f = await pausedFixture();
  const id = f.latest().id;
  const read = deferred<WorkflowRun | undefined>();
  f.workflows.latestRun.mockReturnValueOnce(read.promise);
  const continuing = f.engine.continue(f.saved.id, id);
  expect(await f.engine.stopRun(f.saved.id, id)).toEqual({ ok: false, reason: "notPaused" });
  expect(await f.engine.run(f.saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
  read.resolve(f.latest());
  expect(await continuing).toEqual({ ok: true });
  await f.waitSend(2);
});

it.each([
  { ignoreCase: false, response: "approved", route: "match" },
  { ignoreCase: false, response: "APPROVED", route: "noMatch" },
  { ignoreCase: true, response: "APPROVED", route: "match" },
  { ignoreCase: true, response: "not yet", route: "noMatch" },
])("checks text substrings: %j", async ({ ignoreCase, response, route }) => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ ignoreCase, onMatch: "two" });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, `Before ${response} after`);
  await f.waitSend(2);
  expect(f.latest().steps[1]).toMatchObject({
    route,
    status: "running",
    condition: f.saved.steps[1].condition,
  });
  f.done(1);
  await f.waitSend(3);
  f.done(2);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
  f.writes.forEach((run) => expect(normalizeWorkflowRun(run)).toEqual(run));
});
it.each([false, true])("checks regex patterns with ignoreCase %s", async (ignoreCase) => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({
    mode: "regex",
    pattern: "^approved: [0-9]+$",
    ignoreCase,
    onMatch: "two",
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "APPROVED: 42");
  await f.waitSend(2);
  expect(f.latest().steps[1].route).toBe(ignoreCase ? "match" : "noMatch");
  f.done(1);
  await f.waitSend(3);
  f.done(2);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
});
it("jumps over pending steps without sessions, substitution or resource checks and uses the last actual output", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ onMatch: "four" });
  f.saved.steps[1].prompt = "{{output}}".repeat(20);
  f.saved.steps[1].pauseForReview = true;
  f.saved.steps[2].agentId = "deleted";
  f.saved.steps[2].condition = workflowCondition({ onMatch: "end" });
  f.saved.steps.push(workflowStep({ id: "four", prompt: "Finish {{output}}" }));
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Approved " + "x".repeat(2000));
  await f.waitSend(2);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Finish Approved " + "x".repeat(2000) });
  expect(f.latest().steps.map((step) => step.status)).toEqual([
    "done",
    "skipped",
    "skipped",
    "running",
  ]);
  expect(f.latest().steps[1]).toMatchObject({ route: "match", prompt: "{{output}}".repeat(20) });
  expect(f.latest().steps[2]).not.toHaveProperty("route");
  expect(f.agents.get).toHaveBeenCalledTimes(2);
  for (const step of f.latest().steps.slice(1, 3)) expect(step).not.toHaveProperty("sessionId");
  f.done(1);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
  f.writes.forEach((run) => expect(normalizeWorkflowRun(run)).toEqual(run));
});
it("routes a no-match to a later step", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ onNoMatch: "three" });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Needs changes");
  await f.waitSend(2);
  expect(f.latest().steps[1]).toMatchObject({ status: "skipped", route: "noMatch" });
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Finish Needs changes" });
  f.done(1);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
});
it.each(["match", "noMatch"] as const)(
  "finishes on an end route for %s and skips all remaining steps",
  async (route) => {
    const f = fixture();
    f.saved.steps[1].condition = workflowCondition({ onNoMatch: "end" });
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, route === "match" ? "Approved" : "Rejected");
    await f.waitEnd();
    expect(f.latest()).toMatchObject({
      status: "done",
      finishedAt: expect.any(String),
      steps: [{ status: "done" }, { status: "skipped", route }, { status: "skipped" }],
    });
    expect(f.send).toHaveBeenCalledOnce();
    f.writes.forEach((run) => expect(normalizeWorkflowRun(run)).toEqual(run));
  },
);
it("finishes when only the last step is skipped", async () => {
  const f = fixture();
  f.saved.steps[2].condition = workflowCondition();
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0);
  await f.waitSend(2);
  f.done(1, "Approved");
  await f.waitEnd();
  expect(f.latest()).toMatchObject({
    status: "done",
    steps: [{ status: "done" }, { status: "done" }, { status: "skipped", route: "match" }],
  });
  expect(f.send).toHaveBeenCalledTimes(2);
});
it("checks chained conditions against the same previous output", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ onMatch: "three" });
  f.saved.steps[2].condition = workflowCondition({
    mode: "regex",
    pattern: "^Approved$",
    onMatch: "four",
  });
  f.saved.steps.push(
    workflowStep({
      id: "four",
      prompt: "Last {{output}}",
      condition: workflowCondition({ pattern: "missing", onMatch: "end" }),
    }),
  );
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Approved");
  await f.waitSend(2);
  expect(f.latest().steps.map((step) => step.route)).toEqual([
    undefined,
    "match",
    "match",
    "noMatch",
  ]);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Last Approved" });
  f.done(1);
  await f.waitEnd();
  expect(f.latest().steps.map((step) => step.status)).toEqual([
    "done",
    "skipped",
    "skipped",
    "done",
  ]);
});
it("waits for Continue before checking the next condition and retains its run snapshot across edits", async () => {
  const f = fixture();
  f.saved.steps[0].pauseForReview = true;
  f.saved.steps[1].condition = workflowCondition({ onMatch: "three" });
  const condition = structuredClone(f.saved.steps[1].condition);
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.saved.steps[1].condition.pattern = "Changed";
  f.saved.steps[1].condition.onMatch = "end";
  f.done(0, "Approved");
  await f.waitEnd();
  expect(f.latest().status).toBe("paused");
  expect(f.latest().steps[1]).not.toHaveProperty("route");
  expect(f.latest().steps[1].condition).toEqual(condition);
  f.saved.steps = [workflowStep()];
  expect(await f.engine.continue(f.saved.id, f.latest().id)).toEqual({ ok: true });
  await f.waitSend(2);
  expect(f.latest().steps[1]).toMatchObject({ status: "skipped", route: "match", condition });
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Finish Approved" });
  f.done(1);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
});
it("resumes past skipped steps using the last completed reply and checks the next condition", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ onMatch: "three" });
  f.saved.steps[2].pauseForReview = true;
  f.saved.steps.push(
    workflowStep({
      id: "four",
      condition: workflowCondition({ pattern: "Second", onMatch: "four" }),
    }),
  );
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Approved");
  await f.waitSend(2);
  f.done(1, "Second");
  await f.waitEnd();
  expect(f.latest().status).toBe("paused");
  await f.engine.continue(f.saved.id, f.latest().id);
  await f.waitSend(3);
  expect(f.send.mock.calls[2][1]).toMatchObject({ text: "Review Second" });
  expect(f.latest().steps[3].route).toBe("match");
  f.done(2);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
  f.writes.forEach((run) => expect(normalizeWorkflowRun(run)).toEqual(run));
});
it("times out a catastrophic regex and cancels pending steps within three seconds", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ mode: "regex", pattern: "(a+)+$" });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "a".repeat(40) + "b");
  await f.waitEnd();
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "done" },
      { status: "failed", error: S.workflows.runErrors.conditionTimeout(2) },
      { status: "cancelled" },
    ],
  });
  expect(f.latest().steps[1]).not.toHaveProperty("route");
  expect(f.send).toHaveBeenCalledOnce();
}, 3000);
it("reports a short condition error when the regex check throws", async () => {
  const f = fixture();
  f.saved.steps[1].condition = workflowCondition({ mode: "regex" });
  vi.spyOn(vm.Script.prototype, "runInContext").mockImplementationOnce(() => {
    throw new Error("private detail");
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0);
  await f.waitEnd();
  expect(f.latest().steps[1]).toMatchObject({
    status: "failed",
    error: S.workflows.runErrors.conditionFailed(2),
  });
});
it.each(["stop", "quit", "failure"] as const)(
  "preserves skipped steps during %s and cancels the remaining pending steps",
  async (action) => {
    const f = fixture();
    f.saved.steps[1].condition = workflowCondition({ onMatch: "three" });
    f.saved.steps[2].pauseForReview = true;
    f.saved.steps.push(workflowStep({ id: "four" }));
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, "Approved");
    await f.waitSend(2);
    if (action === "stop") {
      f.done(1);
      await f.waitEnd();
      expect(await f.engine.stopRun(f.saved.id, f.latest().id)).toEqual({ ok: true });
    } else if (action === "quit") await f.engine.stop();
    else {
      f.callbacks[1]({ type: "error", code: "failed", sessionId: "session-2" });
      await f.waitEnd();
    }
    expect(f.latest().status).toBe(action === "stop" ? "stopped" : "failed");
    expect(f.latest().steps[1]).toMatchObject({ status: "skipped", route: "match" });
    expect(f.latest().steps[3].status).toBe("cancelled");
    expect(normalizeWorkflowRun(f.latest())).toEqual(f.latest());
  },
);
it.each(["end", "three"])(
  "restores the route and skipped steps when a jump to %s cannot be persisted",
  async (onMatch) => {
    const f = fixture();
    f.saved.steps[1].condition = workflowCondition({ onMatch });
    const write = f.workflows.writeRun.getMockImplementation()!;
    let rejected = false;
    f.workflows.writeRun.mockImplementation(async (...args) => {
      if (!rejected && args[1].steps[1].status === "skipped") {
        rejected = true;
        throw new Error("disk");
      }
      return write(...args);
    });
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, "Approved");
    await f.waitEnd();
    expect(f.latest()).toMatchObject({
      status: "failed",
      steps: [
        { status: "done" },
        { status: "failed", error: S.workflows.runErrors.storage },
        { status: "cancelled" },
      ],
    });
    expect(f.latest().steps[1]).not.toHaveProperty("route");
    expect(normalizeWorkflowRun(f.latest())).toEqual(f.latest());
  },
);

it.each(["match", "noMatch", "default"] as const)(
  "treats end as the terminal target even when a step has that id: %s",
  async (route) => {
    const f = fixture();
    f.saved.steps[1].id = "end";
    f.saved.steps[1].condition = workflowCondition(route === "noMatch" ? { onNoMatch: "end" } : {});
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, route === "match" ? "Approved" : "Rejected");
    if (route === "default") {
      await f.waitSend(2);
      expect(f.latest().steps[1]).toMatchObject({ route: "noMatch", status: "running" });
      f.done(1);
      await f.waitSend(3);
      f.done(2);
    }
    await f.waitEnd();
    expect(f.latest().status).toBe("done");
    expect(f.latest().steps.map((step) => step.status)).toEqual(
      route === "default" ? ["done", "done", "done"] : ["done", "skipped", "skipped"],
    );
  },
);

it.each([false, true])(
  "checks the full live reply or capped saved reply after pause: %s",
  async (pauseForReview) => {
    const f = fixture();
    f.saved.steps[0].pauseForReview = pauseForReview;
    f.saved.steps[1].condition = workflowCondition({
      pattern: "tail",
      onMatch: "end",
      onNoMatch: "end",
    });
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, "x".repeat(MAX_REPLY_TEXT) + "tail");
    await f.waitEnd();
    expect(f.latest().steps[0].response).toBe("x".repeat(MAX_REPLY_TEXT));
    if (pauseForReview) {
      expect(f.latest().status).toBe("paused");
      await f.engine.continue(f.saved.id, f.latest().id);
      await f.waitEnd();
    }
    expect(f.latest()).toMatchObject({
      status: "done",
      steps: [
        { status: "done" },
        { status: "skipped", route: pauseForReview ? "noMatch" : "match" },
        { status: "skipped" },
      ],
    });
    expect(f.send).toHaveBeenCalledOnce();
  },
);

function parallelFixture(count = 2) {
  const f = fixture();
  f.saved.steps = Array.from({ length: count + 1 }, (_, index) =>
    workflowStep({
      id: `step-${index + 1}`,
      prompt: index < count ? `Member ${index + 1} {{output}}` : "Next {{output}}",
      ...(index < count - 1 ? { parallel: true } : {}),
    }),
  );
  return f;
}
it("starts every group member before any finishes and joins outputs in step order", async () => {
  const f = parallelFixture(3);
  await f.engine.run(f.saved.id);
  await f.waitSend(3);
  expect(f.latest().steps.map((step) => step.status)).toEqual([
    "running",
    "running",
    "running",
    "pending",
  ]);
  expect(f.send.mock.calls.map((call) => (call[1] as { text: string }).text)).toEqual([
    "Member 1 ",
    "Member 2 ",
    "Member 3 ",
  ]);
  for (let index = 0; index < 3; index++)
    expect(f.send.mock.calls[index][3]?.title).toContain(`step ${index + 1} of 4`);
  f.done(2, "Third");
  f.done(0, "First");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.send).toHaveBeenCalledTimes(3);
  f.done(1, "Second");
  await f.waitSend(4);
  expect(f.send.mock.calls[3][1]).toMatchObject({
    text: "Next Step 1 output:\nFirst\n\nStep 2 output:\nSecond\n\nStep 3 output:\nThird",
  });
  f.done(3);
  await f.waitEnd();
  expect(f.latest().status).toBe("done");
  expect(new Set(f.latest().steps.map((step) => step.sessionId)).size).toBe(4);
});
it("substitutes the same previous reply into every member of a later group", async () => {
  const f = fixture();
  f.saved.steps[1].parallel = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Shared $& {{output}}");
  await f.waitSend(3);
  expect(f.send.mock.calls[1][1]).toMatchObject({
    text: "Shared $& {{output}} then Shared $& {{output}}",
  });
  expect(f.send.mock.calls[2][1]).toMatchObject({ text: "Finish Shared $& {{output}}" });
  f.done(2);
  f.done(1);
  await f.waitEnd();
});
it.each(["failed", "timeout"] as const)(
  "aborts the other members after %s and writes one settled failure",
  async (code) => {
    const f = parallelFixture(3);
    await f.engine.run(f.saved.id);
    await f.waitSend(3);
    await vi.advanceTimersByTimeAsync(1);
    const signals = f.send.mock.calls.map((call) => call[3]!.signal!);
    const cancelled = vi.fn();
    signals[0].addEventListener("abort", cancelled);
    signals[2].addEventListener("abort", cancelled);
    f.callbacks[0]({ type: "delta", sessionId: "session-1", text: "Partial" });
    const writesBefore = f.writes.length;
    f.callbacks[1]({ type: "error", sessionId: "session-2", code });
    await f.waitEnd();
    expect(cancelled).toHaveBeenCalledTimes(2);
    expect(signals[1].aborted).toBe(false);
    expect(f.writes).toHaveLength(writesBefore + 1);
    expect(f.latest()).toMatchObject({
      status: "failed",
      steps: [
        { status: "cancelled", sessionId: "session-1", error: "Cancelled because step 2 failed." },
        { status: "failed", sessionId: "session-2", error: S.schedules.reasons[code] },
        { status: "cancelled", sessionId: "session-3", error: "Cancelled because step 2 failed." },
        { status: "cancelled" },
      ],
    });
    expect(
      f.latest().steps.some((step) => step.status === "running" || step.response !== undefined),
    ).toBe(false);
    f.done(0, "Late");
    f.done(2, "Late");
    await vi.advanceTimersByTimeAsync(1);
    expect(f.writes).toHaveLength(writesBefore + 1);
  },
);
it("keeps members that completed before a peer failed", async () => {
  const f = parallelFixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  f.done(0, "Finished");
  await vi.advanceTimersByTimeAsync(1);
  f.callbacks[1]({ type: "error", sessionId: "session-2", code: "failed" });
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({ status: "done", response: "Finished" });
  expect(f.send.mock.calls[0][3]?.signal?.aborted).toBe(false);
});
it("cancels an active peer when a delayed resource check fails", async () => {
  const f = parallelFixture();
  const check = deferred<ReturnType<typeof savedAgent>>();
  f.agents.get
    .mockReturnValueOnce(Promise.resolve(savedAgent()))
    .mockReturnValueOnce(check.promise);
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  check.resolve(undefined!);
  await f.waitEnd();
  expect(f.send.mock.calls[0][3]?.signal?.aborted).toBe(true);
  expect(f.latest().steps).toMatchObject([
    { status: "cancelled", error: "Cancelled because step 2 failed." },
    {
      status: "failed",
      error: S.workflows.runErrors.resource(S.schedules.reasons.agentDeleted, "ada"),
    },
    { status: "cancelled" },
  ]);
});
it.each(["end", "step-4"])(
  "a condition at the group start skips every member when routing to %s",
  async (onMatch) => {
    const f = parallelFixture(3);
    delete f.saved.steps[0].parallel;
    f.saved.steps[1].condition = workflowCondition({ onMatch });
    await f.engine.run(f.saved.id);
    await f.waitSend(1);
    f.done(0, "Approved");
    if (onMatch !== "end") {
      await f.waitSend(2);
      expect(f.send.mock.calls[1][1]).toMatchObject({ text: "Next Approved" });
      f.done(1);
    }
    await f.waitEnd();
    expect(
      f
        .latest()
        .steps.slice(1, 3)
        .map((step) => step.status),
    ).toEqual(["skipped", "skipped"]);
    expect(f.latest().steps[1].route).toBe("match");
  },
);
it("a self route at a group start runs the entire group", async () => {
  const f = parallelFixture(3);
  delete f.saved.steps[0].parallel;
  f.saved.steps[1].condition = workflowCondition({ onMatch: "step-2" });
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.done(0, "Approved");
  await f.waitSend(3);
  expect(
    f
      .latest()
      .steps.slice(1, 3)
      .map((step) => step.status),
  ).toEqual(["running", "running"]);
  f.done(1);
  f.done(2);
  await f.waitSend(4);
  f.done(3);
  await f.waitEnd();
});
it.each([false, true])(
  "conditions after a group see the combined output, pause=%s",
  async (pause) => {
    const f = parallelFixture();
    f.saved.steps[1].pauseForReview = pause;
    f.saved.steps[2].condition = workflowCondition({
      pattern: "Step 1 output:\\nFirst\\n\\nStep 2 output:\\nSecond",
      mode: "regex",
      onMatch: "end",
    });
    await f.engine.run(f.saved.id);
    await f.waitSend(2);
    f.done(1, "Second");
    f.done(0, "First");
    await f.waitEnd();
    if (pause) {
      expect(f.latest().status).toBe("paused");
      expect(f.latest().steps[2].route).toBeUndefined();
      await f.engine.continue(f.saved.id, f.latest().id);
      await f.waitEnd();
    }
    expect(f.latest().steps[2]).toMatchObject({ status: "skipped", route: "match" });
    expect(f.send).toHaveBeenCalledTimes(2);
  },
);
it("pauses only after the entire group finishes and rebuilds all replies on Continue", async () => {
  const f = parallelFixture();
  f.saved.steps[1].pauseForReview = true;
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  f.done(1, "Second");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.latest().status).toBe("running");
  f.done(0, "First");
  await f.waitEnd();
  expect(f.latest().status).toBe("paused");
  expect(f.send).toHaveBeenCalledTimes(2);
  f.saved.steps = [workflowStep()];
  await f.engine.continue(f.saved.id, f.latest().id);
  await f.waitSend(3);
  expect(f.send.mock.calls[2][1]).toMatchObject({
    text: "Next Step 1 output:\nFirst\n\nStep 2 output:\nSecond",
  });
  f.done(2);
  await f.waitEnd();
});
it("resumes a group from the capped saved replies of every member", async () => {
  const f = parallelFixture();
  f.saved.steps[1].pauseForReview = true;
  f.saved.steps[2].condition = workflowCondition({
    pattern: "tail",
    onMatch: "end",
    onNoMatch: "end",
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  f.done(0, "x".repeat(MAX_REPLY_TEXT) + "tail");
  f.done(1, "Second");
  await f.waitEnd();
  expect(f.latest().steps[0].response).toHaveLength(MAX_REPLY_TEXT);
  await f.engine.continue(f.saved.id, f.latest().id);
  await f.waitEnd();
  expect(f.latest().steps[2].route).toBe("noMatch");
});
it.each(["empty", "long"])("checks all group prompts before sending any: %s", async (kind) => {
  const f = parallelFixture();
  if (kind === "empty") f.saved.steps[1].prompt = "{{output}}";
  else {
    f.saved.steps.unshift(workflowStep({ id: "initial", prompt: "Initial" }));
    f.saved.steps[1].prompt = "{{output}}";
    f.saved.steps[2].prompt = "{{output}}{{output}}";
  }
  await f.engine.run(f.saved.id);
  if (kind === "long") {
    await f.waitSend(1);
    f.done(0, "x".repeat(MAX_MESSAGE_TEXT));
  }
  await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(kind === "empty" ? 0 : 1);
  expect(f.latest().steps[kind === "empty" ? 1 : 2]).toMatchObject({
    status: "failed",
    error: S.workflows.runErrors[kind === "empty" ? "promptEmpty" : "promptTooLong"],
  });
  expect(f.latest().steps.some((step) => step.status === "running")).toBe(false);
});
it.each([MAX_MESSAGE_TEXT, MAX_MESSAGE_TEXT + 1])(
  "checks combined prompt length including output headings: %s",
  async (length) => {
    const f = parallelFixture();
    f.saved.steps[2].prompt = "{{output}}";
    const overhead = "Step 1 output:\n\n\nStep 2 output:\nB".length;
    await f.engine.run(f.saved.id);
    await f.waitSend(2);
    f.done(0, "A".repeat(length - overhead));
    f.done(1, "B");
    if (length === MAX_MESSAGE_TEXT) {
      await f.waitSend(3);
      expect((f.send.mock.calls[2][1] as { text: string }).text).toHaveLength(length);
      f.done(2);
    }
    await f.waitEnd();
    expect(f.latest().status).toBe(length === MAX_MESSAGE_TEXT ? "done" : "failed");
  },
);
it("quit aborts every active member and saves closedDuringRun without leaving running steps", async () => {
  const f = parallelFixture(3);
  await f.engine.run(f.saved.id);
  await f.waitSend(3);
  await f.engine.stop();
  expect(f.send.mock.calls.every((call) => call[3]?.signal?.aborted)).toBe(true);
  expect(f.latest().steps.slice(0, 3)).toMatchObject(
    Array.from({ length: 3 }, () => ({
      status: "failed",
      error: S.workflows.runErrors.closedDuringRun,
    })),
  );
  expect(f.latest().steps[3].status).toBe("cancelled");
  expect(f.latest().status).toBe("failed");
});
it("quit interrupts all stuck group resource checks", async () => {
  const f = parallelFixture(3);
  f.agents.get.mockImplementation(() => new Promise(() => {}));
  await f.engine.run(f.saved.id);
  await vi.waitFor(() => expect(f.agents.get).toHaveBeenCalledTimes(3), { interval: 1 });
  await f.engine.stop();
  expect(f.send).not.toHaveBeenCalled();
  expect(
    f
      .latest()
      .steps.slice(0, 3)
      .every((step) => step.error === S.workflows.runErrors.closedDuringRun),
  ).toBe(true);
});
it("a three-member group blocks Run and Continue, then returns to one slot for its next step", async () => {
  const f = parallelFixture(3);
  f.items.set("other", { ...f.saved, id: "other", steps: [workflowStep()] });
  f.items.set("paused", { ...f.saved, id: "paused", steps: [workflowStep()] });
  const paused = { ...workflowRun(), status: "paused" as const };
  Object.assign(paused.steps[0], {
    status: "done",
    pauseForReview: true,
    sessionId: "old",
    response: "Old",
  });
  f.runs.set("paused", paused);
  await f.engine.run(f.saved.id);
  await f.waitSend(3);
  expect(await f.engine.run("other")).toEqual({ ok: false, reason: "limit" });
  expect(await f.engine.continue("paused", paused.id)).toEqual({ ok: false, reason: "limit" });
  f.done(0);
  f.done(1);
  f.done(2);
  await f.waitSend(4);
  expect(await f.engine.run("other")).toMatchObject({ ok: true });
  await f.waitSend(5);
  expect(await f.engine.continue("paused", paused.id)).toEqual({ ok: false, reason: "limit" });
  f.done(3);
  f.done(4);
  await f.waitEnd();
});
it("starts a group without waiting when another sequential workflow occupies a slot", async () => {
  const f = parallelFixture(3);
  f.items.set("other", { ...f.saved, id: "other", steps: [workflowStep()] });
  await f.engine.run("other");
  await f.waitSend(1);
  await f.engine.run(f.saved.id);
  await f.waitSend(4);
  expect(
    f
      .latest()
      .steps.slice(0, 3)
      .every((step) => step.status === "running"),
  ).toBe(true);
  f.done(1);
  f.done(2);
  f.done(3);
  await f.waitSend(5);
  f.done(4);
  f.done(0);
  await f.waitEnd();
});
it("waits for cancelled peers to settle before writing the final failure", async () => {
  const f = parallelFixture();
  let cancel!: () => void;
  const aborted = vi.fn();
  f.send.mockImplementationOnce(async (_id, _input, emit, call) => {
    cancel = () => emit({ type: "error", sessionId: "cancelled", code: "failed" });
    call?.signal?.addEventListener("abort", aborted, { once: true });
    return { sessionId: "cancelled" };
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  await vi.advanceTimersByTimeAsync(1);
  const before = f.writes.length;
  f.callbacks[0]({ type: "error", sessionId: "failed", code: "failed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(aborted).toHaveBeenCalledOnce();
  expect(f.writes).toHaveLength(before);
  expect(f.engine.isRunning(f.saved.id)).toBe(true);
  cancel();
  await f.waitEnd();
  expect(f.writes).toHaveLength(before + 1);
  expect(f.latest().steps.map((step) => step.status)).toEqual(["cancelled", "failed", "cancelled"]);
});
it("keeps an already finished group member when quit interrupts its peer", async () => {
  const f = parallelFixture();
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  f.done(0, "Finished");
  await vi.advanceTimersByTimeAsync(1);
  await f.engine.stop();
  expect(f.latest().steps).toMatchObject([
    { status: "done", response: "Finished" },
    { status: "failed", error: S.workflows.runErrors.closedDuringRun },
    { status: "cancelled" },
  ]);
});
it("a send rejected during parallel setup cancels peers without saving a temporary id", async () => {
  const f = parallelFixture();
  const setup = deferred<SessionSendResult>();
  f.send.mockReturnValueOnce(setup.promise);
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  setup.reject(new Error("private setup error"));
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({
    status: "failed",
    error: S.schedules.reasons.failed,
  });
  expect(f.latest().steps[0].sessionId).toBeUndefined();
  expect(f.send.mock.calls[1][3]?.signal?.aborted).toBe(true);
  expect(f.latest().steps[1]).toMatchObject({
    status: "cancelled",
    error: "Cancelled because step 1 failed.",
  });
});
it("cancels a member still in setup and waits for its confirmed session before the final write", async () => {
  const f = parallelFixture();
  const setup = deferred<SessionSendResult>();
  f.send.mockImplementationOnce(async (_id, _input, emit, call) => {
    call?.signal?.addEventListener(
      "abort",
      () => emit({ type: "error", sessionId: "temporary", code: "failed" }),
      { once: true },
    );
    return setup.promise;
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  f.callbacks[0]({ type: "error", sessionId: "failed", code: "failed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(f.latest().status).toBe("running");
  expect(f.send.mock.calls[0][3]?.signal?.aborted).toBe(true);
  setup.resolve({ sessionId: "confirmed" });
  await f.waitEnd();
  expect(f.latest().steps[0]).toMatchObject({
    status: "cancelled",
    sessionId: "confirmed",
    error: "Cancelled because step 2 failed.",
  });
});
it("quit records all members even if one session setup never resolves", async () => {
  const f = parallelFixture();
  const setup = deferred<SessionSendResult>();
  f.send.mockReturnValueOnce(setup.promise);
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  await f.engine.stop();
  expect(
    f
      .latest()
      .steps.slice(0, 2)
      .every(
        (step) => step.status === "failed" && step.error === S.workflows.runErrors.closedDuringRun,
      ),
  ).toBe(true);
  expect(f.send.mock.calls.every((call) => call[3]?.signal?.aborted)).toBe(true);
  const before = structuredClone(f.latest());
  const writes = f.writes.length;
  setup.resolve({ sessionId: "late-session" });
  await vi.advanceTimersByTimeAsync(1);
  expect(f.writes).toHaveLength(writes);
  expect(f.latest()).toEqual(before);
});
it("records an aborted setup that throws failed as cancelled without a session id", async () => {
  const f = parallelFixture();
  const setup = deferred();
  f.send.mockImplementationOnce(async (_id, _input, emit, call) => {
    call?.signal?.addEventListener(
      "abort",
      () => emit({ type: "error", sessionId: "temporary", code: "failed" }),
      { once: true },
    );
    await setup.promise;
    if (call?.signal?.aborted) throw new StorageError("failed");
    return { sessionId: "unexpected" };
  });
  await f.engine.run(f.saved.id);
  await f.waitSend(2);
  await vi.advanceTimersByTimeAsync(1);
  const before = f.writes.length;
  f.callbacks[0]({ type: "error", sessionId: "failed", code: "failed" });
  await vi.advanceTimersByTimeAsync(1);
  expect(f.send.mock.calls[0][3]?.signal?.aborted).toBe(true);
  expect(f.writes).toHaveLength(before);
  setup.resolve();
  await f.waitEnd();
  expect(f.writes).toHaveLength(before + 1);
  expect(f.latest()).toMatchObject({
    status: "failed",
    steps: [
      { status: "cancelled", error: S.workflows.runErrors.parallelCancelled(2) },
      { status: "failed", error: S.schedules.reasons.failed },
      { status: "cancelled" },
    ],
  });
  expect(f.latest().steps[0].sessionId).toBeUndefined();
  expect(
    f.latest().steps.some((step) => step.status === "running" || step.response !== undefined),
  ).toBe(false);
});

it("stops at a held step without passing its reply to the next step", async () => {
  const held = {
    add: vi.fn(async (input: import("../src/guardrails/held-store.js").HeldInput) => ({
      ...input,
      id: "hold-one",
      deliveries: {},
    })),
  };
  const f = fixture(held);
  await f.engine.run(f.saved.id);
  await f.waitSend(1);
  f.callbacks[0]({
    type: "done",
    sessionId: "session-1",
    message: {
      id: "reply",
      role: "agent",
      text: "private",
      createdAt: workflowDate,
      guardrail: { rules: ["Secret"], held: true },
    },
  });
  await f.waitEnd();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.latest()).toMatchObject({
    status: "held",
    steps: [
      { status: "held", sessionId: "session-1" },
      { status: "cancelled" },
      { status: "cancelled" },
    ],
  });
  expect(f.latest().steps[0].response).toBeUndefined();
  expect(held.add).toHaveBeenCalledWith(
    expect.objectContaining({ source: f.saved.name, response: "private", rules: ["Secret"] }),
  );
});

it("stops a running workflow, aborts the step and cancels the remaining steps", async () => {
  const f = fixture();
  const started = await f.engine.run(f.saved.id);
  if (!started.ok) throw Error("workflow did not start");
  await f.waitSend(1);
  const signal = f.send.mock.calls[0][3]!.signal!;
  expect(await f.engine.stopRun(f.saved.id, started.runId)).toEqual({ ok: true });
  expect(signal.aborted).toBe(true);
  expect(f.latest()).toMatchObject({
    status: "stopped",
    steps: [
      { status: "cancelled", sessionId: "session-1" },
      { status: "cancelled" },
      { status: "cancelled" },
    ],
  });
  expect(f.send).toHaveBeenCalledTimes(1);
});
