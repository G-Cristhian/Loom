import fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { importAgents } from "../src/agent-transfer-import.js";
import { createSessionRunner } from "../src/session-runner.js";
import { createScheduler } from "../src/scheduler.js";
import { createWorkflowRunner } from "../src/workflow-runner.js";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { SessionFileStore } from "../src/session-files.js";
import type { SavedProject } from "../src/projects/project.js";
import type { SessionEvent } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { agentInput, ipcFixture } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";
import { transferFile, transferStores } from "./agent-transfer-fixtures.js";
import { workflowCondition, workflowStep } from "./workflow-fixtures.js";

let root: string;
const stops: (() => void | Promise<void>)[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-import-review-"));
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const stores = await transferStores(join(root, "data"));
  const { file } = transferFile();
  file.agents[0].agent.memory.enabled = true;
  file.agents[0].agent.tools.custom = [
    {
      id: "run-script",
      name: "run_script",
      description: "Fixture command",
      type: "script",
      path: join(root, "script.sh"),
      args: [],
    },
  ];
  file.agents[0].agent.tools.terminal.permission = "full";
  file.agents[0].contextFiles = [join(root, "pinned.txt")];
  file.agents[0].schedules[0].trigger = { kind: "interval", every: 1, unit: "minutes" };
  await fs.writeFile(join(root, "pinned.txt"), "PINNED CONTENT");
  await importAgents(JSON.stringify(file), {}, stores);
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const claude = claudeFixture();
  const codex = codexFixture();
  const gemini = geminiFixture();
  const status = vi
    .spyOn(claude.cli, "status")
    .mockResolvedValue({ installed: true, signedIn: true, tokenSaved: false });
  const child = sessionSpawnFixture();
  const executeTool = vi.fn();
  const projects = {
    list: vi.fn(async (): Promise<SavedProject[]> => []),
    get: vi.fn(async () => undefined),
  };
  const runner = createSessionRunner({
    agents: stores.agents,
    sessions,
    projects,
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    workspace: await sessions.ensureWorkspace(),
    spawn: child.start,
    kill: vi.fn<typeof process.kill>(() => true),
    executeTool,
  });
  stops.push(() => runner.stopAll());
  return { ...stores, sessions, runner, child, projects, status, executeTool, file };
}

it.each(["new", "existing", "continued"])(
  "refuses an imported agent in a %s session before context, memory, tools, CLI or message writes",
  async (kind) => {
    const f = await fixture();
    const session =
      kind === "new"
        ? undefined
        : await f.sessions.create({
            agentId: "ada",
            agentName: "Ada",
            agentBackend: "claude",
            text: "Original",
          });
    const read = vi.spyOn(fs, "open");
    const memory = vi.spyOn(f.agents, "readMemory");
    const emit = vi.fn();
    const result = await f.runner.send(
      kind === "existing" ? session!.id : null,
      {
        agentId: "ada",
        text: "Run",
        ...(kind === "continued" ? { continueFrom: session!.id } : {}),
      },
      emit,
      { tools: true },
    );
    expect(result).toEqual({ error: "importedReviewRequired" });
    expect(read.mock.calls.some(([path]) => String(path) === join(root, "pinned.txt"))).toBe(false);
    expect(memory).not.toHaveBeenCalled();
    expect(f.projects.list).not.toHaveBeenCalled();
    expect(f.status).not.toHaveBeenCalled();
    expect(f.child.start).not.toHaveBeenCalled();
    expect(f.executeTool).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    if (session) expect(await f.sessions.get(session.id)).toEqual(session);
    else expect(await f.sessions.list()).toEqual([]);
    expect(f.runner.busy()).toBe(false);
  },
);

it("removes the cancellation listener when the review gate rejects a session", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const emit = vi.fn();
  const remove = vi.spyOn(controller.signal, "removeEventListener");
  expect(
    await f.runner.send(null, { agentId: "ada", text: "Run" }, emit, { signal: controller.signal }),
  ).toEqual({ error: "importedReviewRequired" });
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  controller.abort();
  expect(emit).not.toHaveBeenCalled();
  expect(f.runner.busy()).toBe(false);
});

it("refuses hidden memory turns for an imported replacement", async () => {
  const f = await fixture();
  const session = await f.sessions.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Original",
  });
  await f.sessions.setCliSessionId(session.id, "fixture-thread");
  await expect(f.runner.updateMemory(session.id)).rejects.toMatchObject({
    code: "importedReviewRequired",
  });
  expect(f.child.start).not.toHaveBeenCalled();
  expect(f.status).not.toHaveBeenCalled();
  expect(f.runner.busy()).toBe(false);
});

it("an editor save through agents:save clears the gate and allows a fake turn", async () => {
  const f = await fixture();
  const agent = (await f.agents.get("ada"))!;
  const ipc = ipcFixture({ store: f.agents });
  expect(await ipc.invoke("agents:save", agentInput(agent))).toMatchObject({
    ok: true,
    value: { id: "ada" },
  });
  expect((await f.agents.get("ada"))?.imported).toBeUndefined();
  const events: SessionEvent[] = [];
  const result = await f.runner.send(null, { agentId: "ada", text: "Now reviewed" }, (event) =>
    events.push(event),
  );
  expect(result).toHaveProperty("sessionId");
  await vi.waitFor(() => expect(f.child.start).toHaveBeenCalledOnce());
  f.child.line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Reviewed answer",
    session_id: "fixture-thread",
  });
  await vi.waitFor(() => expect(events.some((event) => event.type === "done")).toBe(true));
});

it.each(["manual", "scheduled"])(
  "the scheduler refuses %s turns without calling its runner",
  async (kind) => {
    vi.useFakeTimers();
    const f = await fixture();
    const schedule = (await f.schedules.list())[0];
    await f.schedules.setEnabled(schedule.id, true);
    const state = new SchedulerStateStore(root);
    await state.initialize();
    const send = vi.fn();
    const engine = createScheduler({
      agents: f.agents,
      projects: f.projects,
      schedules: f.schedules,
      state,
      runner: { send },
      isWindowOpen: () => true,
    });
    stops.push(() => engine.stop());
    await engine.start();
    if (kind === "manual") expect(await engine.runNow(schedule.id)).toEqual({ ok: true });
    else await vi.advanceTimersByTimeAsync(60_250);
    await vi.waitFor(
      async () =>
        expect(await f.schedules.listRuns(schedule.id)).toMatchObject([
          { status: "failed", error: S.transfer.reviewRequired },
        ]),
      { interval: 1 },
    );
    expect(send).not.toHaveBeenCalled();
    expect(f.projects.get).not.toHaveBeenCalled();
  },
);

it("the workflow runner refuses the imported agent and cancels remaining steps", async () => {
  const f = await fixture();
  const workflow = (await f.workflows.list()).find((item) => item.name === "Together")!;
  const send = vi.fn();
  const engine = createWorkflowRunner({
    agents: f.agents,
    projects: f.projects,
    workflows: f.workflows,
    runner: { send },
  });
  stops.push(() => engine.stop());
  expect(await engine.run(workflow.id)).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(engine.isRunning(workflow.id)).toBe(false));
  expect(await f.workflows.latestRun(workflow.id)).toMatchObject({
    status: "failed",
    steps: [
      { status: "failed", error: S.workflows.runErrors.resource(S.transfer.reviewRequired, "ada") },
      { status: "cancelled" },
    ],
  });
  expect(send).not.toHaveBeenCalled();
  expect(f.projects.get).not.toHaveBeenCalled();
});

it("the watch-folder trigger refuses an imported agent before sending a session", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  const folder = join(root, "inbox");
  await fs.mkdir(folder);
  const schedule = (await f.schedules.list())[0];
  const { id, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = schedule;
  await f.schedules.update(id, {
    ...input,
    enabled: true,
    prompt: "Read {{file}}",
    trigger: { kind: "watch", folder },
  });
  const state = new SchedulerStateStore(root);
  await state.initialize();
  const send = vi.fn();
  let hint: (() => void) | undefined;
  const engine = createScheduler({
    agents: f.agents,
    projects: f.projects,
    schedules: f.schedules,
    state,
    runner: { send },
    isWindowOpen: () => true,
    watchFs: {
      readdir: (path) => fs.readdir(path),
      stat: (path) => fs.stat(path),
      lstat: (path) => fs.lstat(path),
      watch: (_path, listener) => {
        hint = listener;
        return Object.assign(new EventEmitter(), { close: vi.fn() });
      },
    },
  });
  stops.push(() => engine.stop());
  await engine.start();
  await engine.idle();
  const path = join(folder, "new.txt");
  await fs.writeFile(path, "Fixture content");
  hint!();
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    await engine.idle();
  }
  await vi.waitFor(
    async () =>
      expect(await f.schedules.listRuns(schedule.id)).toMatchObject([
        { file: path, status: "failed", error: S.transfer.reviewRequired },
      ]),
    { interval: 1 },
  );
  expect(send).not.toHaveBeenCalled();
  expect(f.projects.get).not.toHaveBeenCalled();
});

it.each(["conditional-self", "conditional-forward", "parallel-first", "parallel-last"])(
  "checks imported agents on the %s workflow path",
  async (kind) => {
    const f = await fixture();
    await f.agents.save(agentInput((await f.agents.get("ada"))!));
    const parallel = kind.startsWith("parallel");
    const gatedIndex = kind === "conditional-forward" || kind === "parallel-last" ? 2 : 1;
    const workflow = await f.workflows.create({
      name: "Gated workflow",
      steps: [
        workflowStep({ id: "first", prompt: "Start" }),
        workflowStep({
          id: "branch",
          agentId: gatedIndex === 1 ? "grace" : "ada",
          ...(parallel ? { parallel: true } : {}),
          condition: workflowCondition({
            onMatch: kind === "conditional-forward" ? "last" : "branch",
          }),
        }),
        workflowStep({ id: "last", agentId: gatedIndex === 2 ? "grace" : "ada" }),
      ],
    });
    const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
      async (_id, _input, callback) => {
        callback({
          sessionId: "reviewed-session",
          type: "done",
          message: {
            id: "reply",
            role: "agent",
            text: "approved",
            createdAt: new Date().toISOString(),
          },
        });
        return { sessionId: "reviewed-session" };
      },
    );
    const engine = createWorkflowRunner({
      agents: f.agents,
      projects: f.projects,
      workflows: f.workflows,
      runner: { send },
    });
    stops.push(() => engine.stop());
    expect(await engine.run(workflow.id)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(engine.isRunning(workflow.id)).toBe(false));
    const run = (await f.workflows.latestRun(workflow.id))!;
    expect(run.status).toBe("failed");
    expect(run.steps[gatedIndex]).toMatchObject({
      status: "failed",
      error: S.workflows.runErrors.resource(S.transfer.reviewRequired, "grace"),
    });
    expect(
      send.mock.calls.every(([, input]) => (input as { agentId: string }).agentId === "ada"),
    ).toBe(true);
    expect(run.steps[0].status).toBe("done");
    if (kind === "conditional-forward")
      expect(run.steps[1]).toMatchObject({ status: "skipped", route: "match" });
  },
);

it("preserves a condition that skips an imported agent without running it", async () => {
  const f = await fixture();
  await f.agents.save(agentInput((await f.agents.get("ada"))!));
  const workflow = await f.workflows.create({
    name: "Skip imported",
    steps: [
      workflowStep({ id: "first" }),
      workflowStep({ id: "branch", agentId: "grace", condition: workflowCondition() }),
    ],
  });
  const send = vi.fn<Parameters<typeof createWorkflowRunner>[0]["runner"]["send"]>(
    async (_id, _input, callback) => {
      callback({
        sessionId: "reviewed-session",
        type: "done",
        message: {
          id: "reply",
          role: "agent",
          text: "approved",
          createdAt: new Date().toISOString(),
        },
      });
      return { sessionId: "reviewed-session" };
    },
  );
  const engine = createWorkflowRunner({
    agents: f.agents,
    projects: f.projects,
    workflows: f.workflows,
    runner: { send },
  });
  stops.push(() => engine.stop());
  await engine.run(workflow.id);
  await vi.waitFor(() => expect(engine.isRunning(workflow.id)).toBe(false));
  expect(await f.workflows.latestRun(workflow.id)).toMatchObject({
    status: "done",
    steps: [{ status: "done" }, { status: "skipped", route: "match" }],
  });
  expect(send).toHaveBeenCalledOnce();
});

it("rechecks the gate when a paused workflow resumes after replacement", async () => {
  const f = await fixture();
  const workflow = (await f.workflows.list()).find((item) => item.name === "Together")!;
  const run = {
    id: "paused-run",
    startedAt: new Date().toISOString(),
    status: "paused" as const,
    steps: workflow.steps.map((step, index) => ({
      stepId: step.id,
      agentId: step.agentId,
      prompt: step.prompt,
      ...(index === 0
        ? {
            status: "done" as const,
            pauseForReview: true as const,
            sessionId: "earlier-session",
            response: "Earlier answer",
          }
        : { status: "pending" as const }),
    })),
  };
  await f.workflows.writeRun(workflow.id, run, workflow.createdAt);
  const send = vi.fn();
  const engine = createWorkflowRunner({
    agents: f.agents,
    projects: f.projects,
    workflows: f.workflows,
    runner: { send },
  });
  stops.push(() => engine.stop());
  expect(await engine.continue(workflow.id, run.id)).toEqual({ ok: true });
  await vi.waitFor(() => expect(engine.isRunning(workflow.id)).toBe(false));
  expect((await f.workflows.latestRun(workflow.id))?.steps[1]).toMatchObject({
    status: "failed",
    error: S.workflows.runErrors.resource(S.transfer.reviewRequired, "grace"),
  });
  expect(send).not.toHaveBeenCalled();
});

it("refuses tool follow-ups if an active agent is replaced by an import", async () => {
  const f = await fixture();
  await f.agents.save(agentInput((await f.agents.get("ada"))!));
  const events: SessionEvent[] = [];
  await f.runner.send(
    null,
    { agentId: "ada", text: "Use the fixture tool" },
    (event) => events.push(event),
    { tools: true },
  );
  await vi.waitFor(() => expect(f.child.start).toHaveBeenCalledOnce());
  await importAgents(JSON.stringify(f.file), { a1: "replace", a2: "skip" }, f);
  f.child.line({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "fixture-thread",
    result: '```loom-tool\n{"tool":"run_script"}\n```',
  });
  await vi.waitFor(() =>
    expect(events).toContainEqual(
      expect.objectContaining({ type: "error", code: "importedReviewRequired" }),
    ),
  );
  expect(f.executeTool).not.toHaveBeenCalled();
  expect(f.child.start).toHaveBeenCalledOnce();
  expect(f.runner.busy()).toBe(false);
});

it.each(["missing", "invalid-json", "null", "array", "unreadable"])(
  "fails closed for %s review metadata and refuses a fake session",
  async (kind) => {
    const f = await fixture();
    await f.agents.save(agentInput((await f.agents.get("ada"))!));
    const path = join(f.root, "agents", "ada", "agent.json");
    if (kind === "missing") await fs.rm(path);
    else if (kind === "unreadable") {
      const read = fs.readFile;
      vi.spyOn(fs, "readFile").mockImplementation((...args: Parameters<typeof fs.readFile>) => {
        if (String(args[0]) === path)
          return Promise.reject(
            Object.assign(new Error("Fixture permission failure"), { code: "EACCES" }),
          );
        return read(...args);
      });
    } else
      await fs.writeFile(path, kind === "invalid-json" ? "{" : kind === "null" ? "null" : "[]");
    expect((await f.agents.get("ada"))?.imported).toBe(true);
    expect((await f.agents.list()).find((agent) => agent.id === "ada")?.imported).toBe(true);
    expect(await f.runner.send(null, { agentId: "ada", text: "Run" }, vi.fn())).toEqual({
      error: "importedReviewRequired",
    });
    expect(f.child.start).not.toHaveBeenCalled();
    expect(f.status).not.toHaveBeenCalled();
  },
);
