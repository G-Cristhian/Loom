import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { createScheduleOutput } from "../src/schedule-output.js";
import { createScheduler, SCHEDULE_TIMEOUT_MS } from "../src/scheduler.js";
import { createSessionRunner } from "../src/session-runner.js";
import {
  MAX_REPLY_TEXT,
  type SessionEvent,
  type SessionInput,
  type SessionErrorCode,
} from "../src/sessions/session.js";
import type { ScheduleInput } from "../src/schedules/schedule.js";
import { MINUTE } from "../src/schedules/slots.js";
import { S } from "../src/strings.js";
import { agentInput, deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

const slotAt = (minutes: number) =>
  new Date(Date.parse(scheduleDate) + minutes * MINUTE).toISOString();
let root: string;
const outputFolders: string[] = [];
const engines: ReturnType<typeof createScheduler>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-scheduler-"));
  vi.useFakeTimers();
  vi.setSystemTime(scheduleDate);
});
afterEach(async () => {
  engines.splice(0).forEach((engine) => engine.stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
  await Promise.all(
    outputFolders.splice(0).map((folder) => fs.rm(folder, { recursive: true, force: true })),
  );
});
async function fixture(input: Partial<ScheduleInput> = {}) {
  const agents = new AgentFileStore(root, fakeKeychain(), join(root, "home"));
  await agents.initialize();
  await agents.save(draft());
  const projects = new ProjectFileStore(root, (id) => agents.has(id));
  await projects.initialize();
  const keychain = fakeKeychain();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
  const schedules = new ScheduleFileStore(root, { projects, keychain });
  await schedules.initialize();
  const saved = await schedules.create(
    scheduleInput({ trigger: { kind: "interval", every: 1, unit: "minutes" }, ...input }),
  );
  const sessions = new SessionFileStore(root);
  await sessions.initialize();
  const state = new SchedulerStateStore(root);
  await state.initialize();
  const callbacks = new Map<string, (event: SessionEvent) => void>();
  const send = vi.fn<ReturnType<typeof createSessionRunner>["send"]>(
    async (_id, input, emit, call) => {
      const request = input as SessionInput;
      const session = await sessions.create({
        ...request,
        agentName: "Ada",
        agentBackend: "claude",
        title: call?.title,
      });
      callbacks.set(session.id, emit);
      emit({ type: "started", sessionId: session.id });
      return { sessionId: session.id };
    },
  );
  const runner = { send };
  const onSessionEvent = vi.fn();
  const onRunsChanged = vi.fn();
  const onStatusChanged = vi.fn();
  const isWindowOpen = vi.fn(() => true);
  const appendOutput = vi.fn(createScheduleOutput(root, projects));
  const notify = vi.fn();
  const options = {
    appendOutput,
    notify,
    keychain,
    fetch,
    agents,
    projects,
    schedules,
    runner,
    state,
    onSessionEvent,
    onRunsChanged,
    onStatusChanged,
    isWindowOpen,
  };
  const engine = createScheduler(options);
  engines.push(engine);
  async function tick(minutes = 1) {
    vi.setSystemTime(Date.now() + (minutes - 1) * MINUTE);
    await vi.advanceTimersToNextTimerAsync();
    const at = Date.now();
    await vi.waitFor(
      async () => expect((await state.get()).lastTick).toBe(new Date(at).toISOString()),
      { interval: 1 },
    );
  }
  async function done(response = "Reply", index = 0) {
    const id = [...callbacks.keys()][index];
    callbacks.get(id)!({
      sessionId: id,
      type: "done",
      message: { id: "reply", role: "agent", text: response, createdAt: new Date().toISOString() },
    });
    await vi.waitFor(() => expect(onRunsChanged).toHaveBeenCalledWith(saved.id), { interval: 1 });
    return id;
  }
  return {
    ...options,
    sessions,
    saved,
    engine,
    callbacks,
    tick,
    done,
    runs: () => schedules.listRuns(saved.id),
  };
}
it("fires a new normal session with the schedule agent, project, prompt, title and per-call cap", async () => {
  const f = await fixture({ name: "Scheduled review" });
  const project = await f.projects.create({ name: "App", type: "code", localPath: root });
  await f.schedules.update(
    f.saved.id,
    scheduleInput({ name: f.saved.name, projectId: project.id, trigger: f.saved.trigger }),
  );
  await f.engine.start();
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledExactlyOnceWith(
    null,
    { agentId: "ada", projectId: project.id, text: f.saved.prompt },
    expect.any(Function),
    { timeoutMs: SCHEDULE_TIMEOUT_MS, title: expect.stringMatching(/^Scheduled review · /) },
  );
  const [session] = await f.sessions.list();
  expect(f.onSessionEvent).toHaveBeenCalledWith({ type: "started", sessionId: session.id });
  expect((await f.sessions.get(session.id)).messages).toMatchObject([
    { role: "user", text: f.saved.prompt },
  ]);
  const id = await f.done("x".repeat(MAX_REPLY_TEXT + 1));
  expect(await f.runs()).toMatchObject([
    { status: "ran", response: "x".repeat(MAX_REPLY_TEXT), sessionId: id },
  ]);
  await f.sessions.clear();
  expect(await f.sessions.list()).toEqual([]);
  expect(await f.runs()).toHaveLength(1);
});
it.each([false, true])("trims a session title to 60 characters, manual: %s", async (manual) => {
  const f = await fixture({ name: "Long schedule name ".repeat(4) });
  await f.engine.start();
  if (manual) {
    await f.engine.runNow(f.saved.id);
    await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  } else await f.tick();
  expect((await f.sessions.list())[0].title).toHaveLength(60);
});
it("never fires disabled schedules and rereads a schedule before starting it", async () => {
  const f = await fixture({ enabled: false });
  await f.engine.start();
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  await f.schedules.setEnabled(f.saved.id, true);
  const list = f.schedules.list.bind(f.schedules);
  vi.spyOn(f.schedules, "list").mockImplementationOnce(async () => {
    const result = await list();
    await f.schedules.setEnabled(f.saved.id, false);
    return result;
  });
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toEqual([]);
});
it.each(["agent", "project"] as const)("logs a deleted %s as Skipped", async (kind) => {
  const f = await fixture(kind === "project" ? { projectId: "deleted-project" } : {});
  if (kind === "agent") await f.agents.delete("ada");
  await f.engine.start();
  await f.tick();
  expect(await f.runs()).toMatchObject([
    { status: "skipped", reason: kind === "agent" ? "Agent deleted" : "Project deleted" },
  ]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it.each(["agent", "project", "local path"])("logs an unusable %s as Failed", async (kind) => {
  const f = await fixture();
  if (kind === "agent") await fs.writeFile(join(root, "agents", "ada", "identity.json"), "broken");
  else {
    const project = await f.projects.create({
      name: "App",
      type: "code",
      localPath: join(root, "missing"),
    });
    await f.schedules.update(
      f.saved.id,
      scheduleInput({ projectId: project.id, trigger: f.saved.trigger }),
    );
    if (kind === "project")
      await fs.writeFile(join(root, "projects", project.id, "project.json"), "broken");
  }
  await f.engine.start();
  await f.tick();
  expect(await f.runs()).toMatchObject([
    {
      status: "failed",
      error: kind === "agent" ? "Agent folder not usable" : "Project folder not usable",
    },
  ]);
});
it("skips overlapping slots, then allows another run after completion", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick();
  await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "skipped", reason: "Still running" }]);
  await f.done();
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledTimes(2);
});
it("limits all schedules to two concurrent runs without queueing", async () => {
  const f = await fixture();
  const other = await f.schedules.create(
    scheduleInput({ name: "Second", trigger: f.saved.trigger }),
  );
  const third = await f.schedules.create(
    scheduleInput({ name: "Third", trigger: f.saved.trigger }),
  );
  await f.engine.start();
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledTimes(2);
  expect(await f.schedules.listRuns(other.id)).toEqual([]);
  expect(await f.schedules.listRuns(third.id)).toMatchObject([
    { status: "skipped", reason: "Too many scheduled runs at once" },
  ]);
});
it("fires once for several slots in one tick and aggregates the older slots", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick(2);
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(await f.runs()).toMatchObject([
    {
      status: "skipped",
      startedAt: "2026-12-16T12:01:00.000Z",
      reason: expect.stringContaining("1 missed run (tick delayed)"),
    },
  ]);
});
it("records now on first launch without catch-up", async () => {
  const f = await fixture();
  vi.setSystemTime(Date.now() + 12 * 60 * MINUTE);
  await f.engine.start();
  expect((await f.state.get()).lastTick).toBe(new Date().toISOString());
  expect(await f.runs()).toEqual([]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it("logs one counted window-closed gap per enabled schedule on launch", async () => {
  const f = await fixture();
  const second = await f.schedules.create(
    scheduleInput({ name: "Second", trigger: f.saved.trigger }),
  );
  const disabled = await f.schedules.create(
    scheduleInput({ name: "Disabled", enabled: false, trigger: f.saved.trigger }),
  );
  await f.state.set({ lastTick: scheduleDate, skips: {} });
  vi.setSystemTime(Date.now() + 12 * MINUTE);
  await f.engine.start();
  for (const id of [f.saved.id, second.id]) {
    expect(await f.schedules.listRuns(id)).toMatchObject([
      { status: "skipped", reason: expect.stringContaining("12 missed runs (window closed)") },
    ]);
  }
  expect(await f.schedules.listRuns(disabled.id)).toEqual([]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it("caps long gaps at 10,000+ and labels sleep gaps without running them late", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick(20_000);
  expect(await f.runs()).toMatchObject([
    { status: "skipped", reason: expect.stringContaining("10,000+ missed runs (computer asleep)") },
  ]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it("reports a three-minute sleep gap with the exact count and resumes on the next slot", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick(3);
  expect(await f.runs()).toMatchObject([
    { reason: expect.stringContaining("3 missed runs (computer asleep)") },
  ]);
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it("does not run with a closed window", async () => {
  const f = await fixture();
  await f.engine.start();
  f.isWindowOpen.mockReturnValue(false);
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toMatchObject([
    { reason: expect.stringContaining("1 missed run (window closed)") },
  ]);
});
it("does not tick after stopping, including during a pending list", async () => {
  const f = await fixture();
  await f.engine.start();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.list>>>();
  const list = vi.spyOn(f.schedules, "list").mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(MINUTE + 250);
  expect(list).toHaveBeenCalledOnce();
  f.engine.stop();
  pending.resolve([f.saved]);
  await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(list).toHaveBeenCalledOnce();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z");
  await f.engine.start();
  expect(vi.getTimerCount()).toBe(0);
});
it("skips concurrent ticks and fires the newest slot with one catch-up entry", async () => {
  const f = await fixture();
  await f.engine.start();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.list>>>();
  const list = vi.spyOn(f.schedules, "list").mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(3 * MINUTE);
  expect(list).toHaveBeenCalledOnce();
  expect((await f.state.get()).lastTick).toBe(scheduleDate);
  pending.resolve([]);
  await vi.waitFor(
    async () => expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z"),
    { interval: 1 },
  );
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(await f.runs()).toMatchObject([
    { reason: expect.stringContaining("1 missed run (tick delayed)") },
  ]);
});
it("advances after a tick failure and fires at the next aligned minute", async () => {
  const f = await fixture();
  vi.setSystemTime(Date.now() + 25_000);
  await f.engine.start();
  vi.spyOn(f.schedules, "list").mockRejectedValueOnce(new Error("private failure"));
  await vi.advanceTimersByTimeAsync(35_250);
  await vi.waitFor(
    async () => expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z"),
    { interval: 1 },
  );
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it.each([
  "notConnected",
  "notInstalled",
  "unsupported",
  "failed",
  "timeout",
  "busy",
  "projectFolderUnavailable",
] satisfies SessionErrorCode[])("maps runner %s errors to plain Failed reasons", async (code) => {
  const f = await fixture();
  f.runner.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({ type: "error", sessionId: "failed-session", code });
    return { sessionId: "failed-session" };
  });
  await f.engine.start();
  await f.tick();
  expect(await f.runs()).toMatchObject([
    {
      status: "failed",
      sessionId: "failed-session",
      error:
        code === "busy"
          ? S.schedules.reasons.failed
          : S.schedules.reasons[code === "projectFolderUnavailable" ? "projectUnavailable" : code],
    },
  ]);
});
it.each(["unsupported", "storage"])("logs send setup %s failures", async (kind) => {
  const f = await fixture();
  if (kind === "unsupported") f.runner.send.mockResolvedValueOnce({ error: "unsupported" });
  else f.runner.send.mockRejectedValueOnce(new Error("private details"));
  await f.engine.start();
  await f.tick();
  expect(await f.runs()).toMatchObject([
    { status: "failed", error: kind === "unsupported" ? "Backend not supported" : "Run failed" },
  ]);
});
it("continues a running turn after disabling and never recreates a schedule deleted mid-run", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick();
  await f.schedules.setEnabled(f.saved.id, false);
  await f.tick();
  await f.schedules.delete(f.saved.id);
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({ type: "error", sessionId: id, code: "failed" });
  await f.schedules.listRuns(f.saved.id);
  expect(await fs.readdir(join(root, "schedules"))).toEqual([]);
  expect(f.onRunsChanged).not.toHaveBeenCalled();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it("stores completion after disabling without firing another session", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick();
  await f.schedules.setEnabled(f.saved.id, false);
  await f.tick();
  await f.done();
  expect(await f.runs()).toMatchObject([{ status: "ran" }]);
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it.each([false, true])(
  "uses the real runner with fake spawn and fails at the 15-minute cap, manual: %s",
  async (manual) => {
    const f = await fixture();
    const claude = claudeFixture();
    const codex = codexFixture();
    const gemini = geminiFixture();
    const child = sessionSpawnFixture();
    vi.spyOn(claude.cli, "status").mockResolvedValue({
      installed: true,
      signedIn: true,
      tokenSaved: false,
    });
    const runner = createSessionRunner({
      agents: f.agents,
      projects: f.projects,
      sessions: f.sessions,
      claudeCli: claude.cli,
      codexCli: codex.cli,
      geminiCli: gemini.cli,
      workspace: await f.sessions.ensureWorkspace(),
      spawn: child.start,
      kill: vi.fn<typeof process.kill>(() => true),
    });
    const engine = createScheduler({ ...f, runner });
    engines.push(engine);
    await engine.start();
    if (manual) await engine.runNow(f.saved.id);
    else await f.tick();
    await vi.waitFor(() => expect(child.start).toHaveBeenCalledOnce(), { interval: 1 });
    await f.schedules.setEnabled(f.saved.id, false);
    await vi.advanceTimersByTimeAsync(14 * MINUTE);
    expect(await f.runs()).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await vi.waitFor(
      async () =>
        expect(await f.runs()).toMatchObject([
          { status: "failed", error: "Timed out after 15 minutes", sessionId: expect.any(String) },
        ]),
      { interval: 1 },
    );
    expect((await f.runs())[0].trigger).toBe(manual ? "manual" : undefined);
    expect(await f.sessions.trace((await f.runs())[0].sessionId!)).toMatchObject({
      end: { reason: "limit", limit: S.sessions.trace.timeLimit },
      steps: expect.arrayContaining([expect.objectContaining({ kind: "model" })]),
    });
    runner.stopAll();
  },
);
it("continues evaluating other schedules after one read fails without repeating their slots", async () => {
  const f = await fixture();
  const second = await f.schedules.create(
    scheduleInput({ name: "Second", trigger: f.saved.trigger }),
  );
  const get = f.schedules.get.bind(f.schedules);
  vi.spyOn(f.schedules, "get").mockImplementation(async (id) => {
    if (id === f.saved.id) throw new Error("read failed");
    return get(id);
  });
  await f.engine.start();
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
  await f.tick();
  expect(await f.schedules.listRuns(second.id)).toMatchObject([
    { startedAt: "2026-12-16T12:02:00.000Z", reason: "Still running" },
  ]);
});
it("treats corrupt persisted scheduler state as first launch", async () => {
  const f = await fixture();
  await fs.writeFile(join(root, "scheduler.json"), "corrupt");
  vi.setSystemTime(Date.now() + 60 * MINUTE);
  await f.engine.start();
  expect(await f.runs()).toEqual([]);
  expect((await f.state.get()).lastTick).toBe(new Date().toISOString());
});
it("does not repeat a cron slot if state persistence fails or the clock moves backwards", async () => {
  const f = await fixture({ trigger: { kind: "cron", expression: "* * * * *" } });
  await f.engine.start();
  vi.spyOn(f.state, "set").mockRejectedValueOnce(new Error("write failed"));
  await vi.advanceTimersByTimeAsync(MINUTE + 250);
  await vi.waitFor(() => expect(f.runner.send).toHaveBeenCalledOnce(), { interval: 1 });
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  await f.done();
  vi.setSystemTime("2026-12-16T12:00:00.000Z");
  await vi.advanceTimersByTimeAsync(MINUTE + 250);
  await vi.waitFor(
    async () => expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z"),
    { interval: 1 },
  );
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(await f.runs()).toHaveLength(1);
});
it.each([false, true])(
  "waits for cancelled turns to finish their log writes during shutdown, manual: %s",
  async (manual) => {
    const f = await fixture();
    await f.engine.start();
    if (manual) {
      await f.engine.runNow(f.saved.id);
      await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    } else await f.tick();
    const blocked = deferred();
    const write = f.schedules.writeRun.bind(f.schedules);
    const writing = vi.spyOn(f.schedules, "writeRun").mockImplementation(async (...args) => {
      await blocked.promise;
      return write(...args);
    });
    let stopped = false;
    const stopping = f.engine.stop().then(() => {
      stopped = true;
    });
    const id = [...f.callbacks.keys()][0];
    f.callbacks.get(id)!({ type: "error", sessionId: id, code: "failed" });
    await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce(), { interval: 1 });
    expect(stopped).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    blocked.resolve();
    await stopping;
    expect(await f.runs()).toMatchObject([
      { status: "failed", error: "Loom was closed during the run", sessionId: id },
    ]);
    expect((await f.runs())[0].trigger).toBe(manual ? "manual" : undefined);
  },
);

it.each([true, false])(
  "runs immediately with a manual title and preserves schedule bytes and clock, enabled: %s",
  async (enabled) => {
    const f = await fixture({ enabled });
    await f.engine.start();
    const path = join(root, "schedules", f.saved.id, "schedule.json");
    const before = await fs.readFile(path, "utf8");
    const stat = await fs.stat(path);
    f.isWindowOpen.mockReturnValue(false);
    expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: true });
    expect((await f.engine.status(f.saved.id)).running).toBe(true);
    await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    expect(f.runner.send).toHaveBeenCalledExactlyOnceWith(
      null,
      { agentId: "ada", projectId: undefined, text: f.saved.prompt },
      expect.any(Function),
      {
        timeoutMs: SCHEDULE_TIMEOUT_MS,
        title: S.schedules.manualSessionTitle(
          f.saved.name,
          new Date(scheduleDate).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        ),
      },
    );
    await f.done();
    await vi.waitFor(async () => expect((await f.engine.status(f.saved.id)).running).toBe(false), {
      interval: 1,
    });
    expect(await f.runs()).toMatchObject([
      { status: "ran", trigger: "manual", startedAt: scheduleDate },
    ]);
    expect(await fs.readFile(path, "utf8")).toBe(before);
    expect((await fs.stat(path)).mtimeMs).toBe(stat.mtimeMs);
    expect(await f.state.get()).toEqual({ lastTick: scheduleDate, skips: {} });
    expect(f.onStatusChanged.mock.calls).toEqual([[f.saved.id], [f.saved.id]]);
  },
);
it("returns typed refusals when stopped, missing or already active and rejects concurrent manual clicks", async () => {
  const f = await fixture();
  expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: false, reason: "notRunning" });
  await f.engine.start();
  expect(await f.engine.runNow("missing")).toEqual({ ok: false, reason: "notFound" });
  expect(await Promise.all([f.engine.runNow(f.saved.id), f.engine.runNow(f.saved.id)])).toEqual([
    { ok: true },
    { ok: false, reason: "alreadyRunning" },
  ]);
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  await f.done();
  await f.engine.stop();
  expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: false, reason: "notRunning" });
});
it("refuses Run now during a scheduled run", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.tick();
  expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: false, reason: "alreadyRunning" });
  expect(await f.runs()).toEqual([]);
});
it("notifies status changes when a scheduled run starts and ends", async () => {
  const f = await fixture();
  await f.engine.start();
  expect(f.onStatusChanged).not.toHaveBeenCalled();
  await f.tick();
  expect(f.onStatusChanged).toHaveBeenCalledExactlyOnceWith(f.saved.id);
  expect((await f.engine.status(f.saved.id)).running).toBe(true);
  await f.done();
  await vi.waitFor(async () => expect((await f.engine.status(f.saved.id)).running).toBe(false), {
    interval: 1,
  });
  expect(f.onStatusChanged.mock.calls).toEqual([[f.saved.id], [f.saved.id]]);
  expect((await f.runs())[0].trigger).toBeUndefined();
});
it("logs a manual skip at the two-run limit without starting another run", async () => {
  const f = await fixture();
  const second = await f.schedules.create(scheduleInput({ name: "Second", enabled: false }));
  const third = await f.schedules.create(scheduleInput({ name: "Third", enabled: false }));
  await f.engine.start();
  await f.engine.runNow(second.id);
  await f.engine.runNow(third.id);
  expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: true });
  await vi.waitFor(
    async () =>
      expect(await f.runs()).toMatchObject([
        { status: "skipped", trigger: "manual", reason: S.schedules.reasons.limit },
      ]),
    { interval: 1 },
  );
  expect((await f.engine.status(f.saved.id)).running).toBe(false);
  expect(f.runner.send).toHaveBeenCalledTimes(2);
});
it("logs Still running without a manual marker for a slot during a manual run", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.engine.runNow(f.saved.id);
  await f.tick();
  expect(await f.runs()).toMatchObject([
    { status: "skipped", reason: S.schedules.reasons.stillRunning },
  ]);
  expect((await f.runs())[0].trigger).toBeUndefined();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it("does not consume the scheduled minute when a manual run finishes before its tick", async () => {
  const f = await fixture();
  await f.engine.start();
  await vi.advanceTimersByTimeAsync(MINUTE);
  await f.engine.runNow(f.saved.id);
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  await f.done();
  await vi.waitFor(async () => expect((await f.engine.status(f.saved.id)).running).toBe(false), {
    interval: 1,
  });
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledTimes(2);
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z");
  expect(await f.runs()).toHaveLength(1);
});
it("saves the next slot and immediate manual history without touching the schedule, then resumes normally", async () => {
  const f = await fixture();
  await f.engine.start();
  const path = join(root, "schedules", f.saved.id, "schedule.json");
  const before = await fs.readFile(path, "utf8");
  const stat = await fs.stat(path);
  const slot = "2026-12-16T12:01:00.000Z";
  expect(await f.engine.status(f.saved.id)).toEqual({ running: false, nextRun: slot });
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({ ok: true, slot });
  expect(await f.engine.status(f.saved.id)).toEqual({
    running: false,
    nextRun: slot,
    skippedRun: slot,
  });
  expect(await f.state.get()).toEqual({
    lastTick: scheduleDate,
    skips: { [f.saved.id]: { slot, updatedAt: f.saved.updatedAt } },
  });
  expect(await f.runs()).toMatchObject([
    {
      status: "skipped",
      trigger: "manual",
      startedAt: slot,
      reason: S.schedules.reasons.manualSkip,
    },
  ]);
  expect(f.onRunsChanged).toHaveBeenCalledOnce();
  expect(f.onStatusChanged).toHaveBeenCalledOnce();
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({
    ok: false,
    reason: "alreadySkipped",
  });
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toHaveLength(1);
  expect((await f.state.get()).skips).toEqual({});
  expect(f.onStatusChanged).toHaveBeenCalledTimes(2);
  expect(await f.engine.status(f.saved.id)).toEqual({
    running: false,
    nextRun: "2026-12-16T12:02:00.000Z",
  });
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(await fs.readFile(path, "utf8")).toBe(before);
  expect((await fs.stat(path)).mtimeMs).toBe(stat.mtimeMs);
});
it("persists a skip across a restart without duplicating its history", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(1));
  await f.engine.stop();
  const engine = createScheduler(f);
  engines.push(engine);
  await engine.start();
  expect((await engine.status(f.saved.id)).skippedRun).toBe("2026-12-16T12:01:00.000Z");
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toHaveLength(1);
  expect((await f.state.get()).skips).toEqual({});
  await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it.each(["edit", "disable", "delete"])(
  "drops a skip after %s, ignoring it in status before the next save",
  async (change) => {
    const f = await fixture({ trigger: { kind: "interval", every: 1, unit: "hours" } });
    await f.engine.start();
    await f.engine.skipNext(f.saved.id, slotAt(60));
    vi.setSystemTime(Date.now() + 1000);
    if (change === "edit")
      await f.schedules.update(
        f.saved.id,
        scheduleInput({ name: "Edited", trigger: f.saved.trigger }),
      );
    else if (change === "disable") await f.schedules.setEnabled(f.saved.id, false);
    else await f.schedules.delete(f.saved.id);
    const status = await f.engine.status(f.saved.id);
    expect(status.skippedRun).toBeUndefined();
    if (change !== "edit") expect(status.nextRun).toBeUndefined();
    await f.tick();
    expect((await f.state.get()).skips).toEqual({});
    if (change !== "delete")
      expect(await f.runs()).toMatchObject([
        { trigger: "manual", reason: S.schedules.reasons.manualSkip },
      ]);
    expect(f.onStatusChanged).toHaveBeenLastCalledWith(f.saved.id);
  },
);
it.each([1, 3])(
  "excludes a skipped slot from a window-closed launch gap of %s slots",
  async (count) => {
    const f = await fixture();
    await f.engine.start();
    await f.engine.skipNext(f.saved.id, slotAt(1));
    await f.engine.stop();
    vi.setSystemTime(Date.parse(scheduleDate) + count * MINUTE);
    const engine = createScheduler(f);
    engines.push(engine);
    await engine.start();
    const runs = await f.runs();
    expect(runs.filter((run) => run.trigger === "manual")).toHaveLength(1);
    const missed = runs.filter((run) => !run.trigger);
    if (count === 1) expect(missed).toEqual([]);
    else {
      const format = (minutes: number) =>
        new Date(Date.parse(scheduleDate) + minutes * MINUTE).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
      expect(missed).toMatchObject([
        {
          startedAt: "2026-12-16T12:02:00.000Z",
          reason: S.schedules.reasons.missed(
            2,
            false,
            S.schedules.reasons.windowClosed,
            format(2),
            format(3),
          ),
        },
      ]);
    }
    expect((await f.state.get()).skips).toEqual({});
    expect(f.runner.send).not.toHaveBeenCalled();
  },
);
it.each(["closed", "asleep", "delayed"])(
  "excludes the skip during a %s gap while the scheduler is alive",
  async (kind) => {
    const f = await fixture();
    await f.engine.start();
    await f.engine.skipNext(f.saved.id, slotAt(1));
    if (kind === "closed") f.isWindowOpen.mockReturnValue(false);
    await f.tick(kind === "delayed" ? 2 : 3);
    const missed = (await f.runs()).filter((run) => !run.trigger);
    if (kind === "delayed") {
      expect(missed).toEqual([]);
      expect(f.runner.send).toHaveBeenCalledOnce();
    } else
      expect(missed).toMatchObject([
        { startedAt: "2026-12-16T12:02:00.000Z", reason: expect.stringContaining("2 missed runs") },
      ]);
    expect((await f.state.get()).skips).toEqual({});
  },
);
it("refuses missing, disabled and cron schedules without a slot in 366 days", async () => {
  const f = await fixture({ enabled: false });
  await f.engine.start();
  expect(await f.engine.skipNext("missing", slotAt(1))).toEqual({ ok: false, reason: "notFound" });
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({ ok: false, reason: "disabled" });
  await f.schedules.update(
    f.saved.id,
    scheduleInput({ trigger: { kind: "cron", expression: "0 0 29 2 *" } }),
  );
  expect(await f.engine.status(f.saved.id)).toEqual({ running: false });
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({
    ok: false,
    reason: "noUpcomingSlot",
  });
  expect(await f.runs()).toEqual([]);
});
it("searches strictly after now even on a slot boundary", async () => {
  const f = await fixture();
  await f.engine.start();
  vi.setSystemTime(Date.parse(scheduleDate) + MINUTE);
  expect(await f.engine.skipNext(f.saved.id, slotAt(2))).toEqual({
    ok: true,
    slot: "2026-12-16T12:02:00.000Z",
  });
});
it.each(["time", "edit", "expired skip"])(
  "refuses a stale named slot after %s without state, history or catch-up writes",
  async (change) => {
    const f = await fixture();
    await f.engine.start();
    const expectedSlot = (await f.engine.status(f.saved.id)).nextRun!;
    if (change === "expired skip") await f.engine.skipNext(f.saved.id, expectedSlot);
    vi.setSystemTime(Date.parse(scheduleDate) + 3 * MINUTE);
    if (change === "edit")
      await f.schedules.update(
        f.saved.id,
        scheduleInput({ trigger: { kind: "interval", every: 1, unit: "hours" } }),
      );
    const before = await fs.readFile(join(root, "scheduler.json"), "utf8");
    const runs = await f.runs();
    const save = vi.spyOn(f.state, "set");
    const write = vi.spyOn(f.schedules, "writeRun");
    const list = vi.spyOn(f.schedules, "list");
    expect(await f.engine.skipNext(f.saved.id, expectedSlot)).toEqual({
      ok: false,
      reason: "slotChanged",
    });
    expect(save).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(f.runner.send).not.toHaveBeenCalled();
    expect(await fs.readFile(join(root, "scheduler.json"), "utf8")).toBe(before);
    expect(await f.runs()).toEqual(runs);
  },
);
it.each([false, true])(
  "refuses Skip after stop without reading, writing or catching up, expired skip: %s",
  async (expired) => {
    const f = await fixture();
    await f.engine.start();
    if (expired) await f.engine.skipNext(f.saved.id, slotAt(1));
    await f.engine.stop();
    const before = await fs.readFile(join(root, "scheduler.json"), "utf8");
    const runs = await f.runs();
    vi.setSystemTime(Date.parse(scheduleDate) + 3 * MINUTE);
    const save = vi.spyOn(f.state, "set");
    const write = vi.spyOn(f.schedules, "writeRun");
    const get = vi.spyOn(f.schedules, "get");
    const list = vi.spyOn(f.schedules, "list");
    expect(await f.engine.skipNext(f.saved.id, slotAt(4))).toEqual({
      ok: false,
      reason: "notRunning",
    });
    expect(save).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(f.runner.send).not.toHaveBeenCalled();
    expect(await fs.readFile(join(root, "scheduler.json"), "utf8")).toBe(before);
    expect(await f.runs()).toEqual(runs);
  },
);
it("serializes simultaneous skip clicks into one entry", async () => {
  const f = await fixture();
  await f.engine.start();
  expect(
    await Promise.all([
      f.engine.skipNext(f.saved.id, slotAt(1)),
      f.engine.skipNext(f.saved.id, slotAt(1)),
    ]),
  ).toEqual([
    { ok: true, slot: "2026-12-16T12:01:00.000Z" },
    { ok: false, reason: "alreadySkipped" },
  ]);
  expect(await f.runs()).toHaveLength(1);
});
it.each(["state", "history"])(
  "rejects a failed %s write without leaving an invisible skip",
  async (kind) => {
    const f = await fixture();
    await f.engine.start();
    if (kind === "state") vi.spyOn(f.state, "set").mockRejectedValueOnce(new Error("write failed"));
    else vi.spyOn(f.schedules, "writeRun").mockRejectedValueOnce(new Error("write failed"));
    await expect(f.engine.skipNext(f.saved.id, slotAt(1))).rejects.toThrow("write failed");
    expect((await f.engine.status(f.saved.id)).skippedRun).toBeUndefined();
    expect((await f.state.get()).skips).toEqual({});
    expect(await f.runs()).toEqual([]);
    await f.tick();
    expect(f.runner.send).toHaveBeenCalledOnce();
  },
);
it("keeps a saved skip when notifying the renderer fails", async () => {
  const f = await fixture();
  await f.engine.start();
  f.onRunsChanged.mockImplementationOnce(() => {
    throw new Error("renderer unavailable");
  });
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({ ok: true, slot: slotAt(1) });
  expect((await f.state.get()).skips[f.saved.id].slot).toBe(slotAt(1));
  expect(f.onStatusChanged).toHaveBeenCalledExactlyOnceWith(f.saved.id);
  await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toHaveLength(1);
});

async function outputFixture() {
  const f = await fixture();
  const folder = await fs.mkdtemp(join(tmpdir(), "loom-scheduler-project-"));
  outputFolders.push(folder);
  const project = await f.projects.create({ name: "Output", type: "code", localPath: folder });
  const saved = await f.schedules.update(
    f.saved.id,
    scheduleInput({
      trigger: f.saved.trigger,
      projectId: project.id,
      output: { file: "notes/log.md", notify: true },
    }),
  );
  const writeRun = vi.spyOn(f.schedules, "writeRun");
  return { ...f, folder, project, saved, writeRun, target: join(folder, "notes/log.md") };
}
it.each([false, true])(
  "writes successful replies and notifies before saving one run, manual: %s",
  async (manual) => {
    const f = await outputFixture();
    await f.engine.start();
    if (manual) {
      expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: true });
      await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    } else await f.tick();
    await f.done("\n  First   line\nSecond");
    const [run] = await f.runs();
    expect(run).toMatchObject({
      status: "ran",
      response: "\n  First   line\nSecond",
      ...(manual ? { trigger: "manual" } : {}),
    });
    expect(run.outputError).toBeUndefined();
    expect(await fs.readFile(f.target, "utf8")).toBe(
      S.schedules.output.entry(run.finishedAt!, f.saved.name, run.response!),
    );
    expect(f.notify).toHaveBeenCalledExactlyOnceWith({
      scheduleId: f.saved.id,
      title: f.saved.name,
      body: "First line",
    });
    expect(f.writeRun).toHaveBeenCalledOnce();
    expect(f.appendOutput.mock.invocationCallOrder[0]).toBeLessThan(
      f.writeRun.mock.invocationCallOrder[0],
    );
    expect(f.notify.mock.invocationCallOrder[0]).toBeLessThan(
      f.writeRun.mock.invocationCallOrder[0],
    );
  },
);
it("failed runs notify using the error without appending", async () => {
  const f = await outputFixture();
  await f.engine.start();
  await f.tick();
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({ sessionId: id, type: "error", code: "notConnected" });
  await vi.waitFor(() => expect(f.notify).toHaveBeenCalledOnce(), { interval: 1 });
  expect(f.notify).toHaveBeenCalledWith({
    scheduleId: f.saved.id,
    title: f.saved.name,
    body: S.schedules.reasons.notConnected,
  });
  expect(f.appendOutput).not.toHaveBeenCalled();
  expect((await f.runs())[0].status).toBe("failed");
  expect(await fs.readdir(f.folder)).toEqual([]);
});
it.each([false, true])(
  "saves successful completion during shutdown without appending or notifying, manual: %s",
  async (manual) => {
    const f = await outputFixture();
    await f.engine.start();
    if (manual) {
      await f.engine.runNow(f.saved.id);
      await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    } else await f.tick();
    const stopping = f.engine.stop();
    await f.done();
    await stopping;
    expect(await f.runs()).toMatchObject([
      {
        status: "ran",
        response: "Reply",
        outputError: S.schedules.output.writeError("notes/log.md"),
      },
    ]);
    expect(f.writeRun).toHaveBeenCalledOnce();
    expect(f.appendOutput).not.toHaveBeenCalled();
    expect(f.notify).not.toHaveBeenCalled();
    expect(await fs.readdir(f.folder)).toEqual([]);
  },
);
it("saves stopAll failures during quit without notifying", async () => {
  const f = await outputFixture();
  const claude = claudeFixture();
  const codex = codexFixture();
  const gemini = geminiFixture();
  const child = sessionSpawnFixture();
  vi.spyOn(claude.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const runner = createSessionRunner({
    agents: f.agents,
    projects: f.projects,
    sessions: f.sessions,
    claudeCli: claude.cli,
    codexCli: codex.cli,
    geminiCli: gemini.cli,
    workspace: await f.sessions.ensureWorkspace(),
    spawn: child.start,
    kill: vi.fn<typeof process.kill>(() => true),
  });
  const engine = createScheduler({ ...f, runner });
  engines.push(engine);
  await engine.start();
  await engine.runNow(f.saved.id);
  await vi.waitFor(() => expect(child.start).toHaveBeenCalledOnce(), { interval: 1 });
  const stopping = engine.stop();
  runner.stopAll();
  await stopping;
  expect(await f.runs()).toMatchObject([
    { status: "failed", error: S.schedules.reasons.closedDuringRun },
  ]);
  expect(f.writeRun).toHaveBeenCalledOnce();
  expect(f.appendOutput).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
});
it("records outputError for a hard link to a schedule file without altering it", async () => {
  const f = await outputFixture();
  await f.engine.start();
  await f.tick();
  const source = join(root, "schedules", f.saved.id, "schedule.json");
  const before = await fs.readFile(source, "utf8");
  await fs.mkdir(join(f.folder, "notes"));
  await fs.link(source, f.target);
  await f.done();
  expect(await f.runs()).toMatchObject([
    {
      status: "ran",
      response: "Reply",
      outputError: S.schedules.output.writeError("notes/log.md"),
    },
  ]);
  expect(f.writeRun).toHaveBeenCalledOnce();
  expect(await fs.readFile(source, "utf8")).toBe(before);
  expect(await fs.readFile(f.target, "utf8")).toBe(before);
});
it("skipped runs, including closed-window catch-up, do not append or notify", async () => {
  const f = await outputFixture();
  await f.agents.delete("ada");
  await f.engine.start();
  await f.tick();
  f.isWindowOpen.mockReturnValue(false);
  await f.tick();
  expect((await f.runs()).every((run) => run.status === "skipped")).toBe(true);
  expect(f.appendOutput).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
});
it.each(["file link", "parent link", "folder", "data folder", "missing folder", "timeout"])(
  "keeps a successful run and records one private outputError for %s",
  async (kind) => {
    const f = await outputFixture();
    await f.engine.start();
    await f.tick();
    const protectedFile = join(root, "protected.md");
    await fs.writeFile(protectedFile, "Protected");
    if (kind === "file link" || kind === "folder") {
      await fs.mkdir(join(f.folder, "notes"));
      if (kind === "file link") await fs.symlink(protectedFile, f.target);
      else await fs.mkdir(f.target);
    }
    if (kind === "parent link") await fs.symlink(root, join(f.folder, "notes"));
    if (kind === "data folder")
      await f.projects.update(f.project.id, { name: "Output", type: "code", localPath: root });
    if (kind === "missing folder") await fs.rm(f.folder, { recursive: true });
    const pending = deferred<typeof f.project>();
    if (kind === "timeout") vi.spyOn(f.projects, "get").mockReturnValueOnce(pending.promise);
    const id = [...f.callbacks.keys()][0];
    f.callbacks.get(id)!({
      sessionId: id,
      type: "done",
      message: { id: "reply", role: "agent", text: "Reply", createdAt: new Date().toISOString() },
    });
    if (kind === "timeout") await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(f.onRunsChanged).toHaveBeenCalledWith(f.saved.id), {
      interval: 1,
    });
    expect(await f.runs()).toMatchObject([
      {
        status: "ran",
        response: "Reply",
        outputError: S.schedules.output.writeError("notes/log.md"),
      },
    ]);
    expect(f.writeRun).toHaveBeenCalledOnce();
    expect(f.notify).toHaveBeenCalledOnce();
    expect(await fs.readFile(protectedFile, "utf8")).toBe("Protected");
    await expect(fs.stat(join(root, "notes"))).rejects.toMatchObject({ code: "ENOENT" });
    if (kind === "timeout") {
      pending.resolve(f.project);
      await vi.advanceTimersByTimeAsync(1);
      expect(await fs.readdir(f.folder)).toEqual([]);
    }
  },
);
it("records outputError when the folder is already missing before the run starts", async () => {
  const f = await outputFixture();
  await fs.rm(f.folder, { recursive: true });
  await f.engine.start();
  await f.tick();
  expect(await f.runs()).toMatchObject([
    { status: "failed", outputError: S.schedules.output.writeError("notes/log.md") },
  ]);
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(f.appendOutput).not.toHaveBeenCalled();
});
it.each(["file", "notify", "neither"])(
  "supports independent output setting %s",
  async (setting) => {
    const f = await outputFixture();
    await f.schedules.update(
      f.saved.id,
      scheduleInput({
        trigger: f.saved.trigger,
        projectId: f.project.id,
        output: { file: setting === "file" ? "notes/log.md" : "", notify: setting === "notify" },
      }),
    );
    await f.engine.start();
    await f.tick();
    await f.done();
    expect(f.appendOutput).toHaveBeenCalledTimes(setting === "file" ? 1 : 0);
    expect(f.notify).toHaveBeenCalledTimes(setting === "notify" ? 1 : 0);
  },
);
it("output edits discard pending skips without changing the interval beyond an ordinary edit", async () => {
  const f = await outputFixture();
  await f.engine.start();
  const slot = (await f.engine.status(f.saved.id)).nextRun!;
  await f.engine.skipNext(f.saved.id, slot);
  vi.setSystemTime(Date.now() + 1_000);
  await f.schedules.update(
    f.saved.id,
    scheduleInput({ trigger: f.saved.trigger, projectId: f.project.id, output: { notify: true } }),
  );
  expect(await f.engine.status(f.saved.id)).toEqual({ running: false, nextRun: slot });
});

const webhookUrl = "https://example.test/schedule-result";
it.each([false, true])(
  "POSTs one successful run with the full stored response and completion timestamp, manual: %s",
  async (manual) => {
    const f = await fixture({ output: { webhook: { url: webhookUrl } } });
    await f.schedules.update(f.saved.id, {
      ...scheduleInput({ trigger: f.saved.trigger }),
      output: { webhook: { url: webhookUrl, secret: "test-secret" } },
    });
    await f.engine.start();
    if (manual) {
      await f.engine.runNow(f.saved.id);
      await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    } else await f.tick();
    const agent = (await f.agents.get("ada"))!;
    await f.agents.save({
      ...agentInput(agent),
      identity: { ...agent.identity, name: "Current name" },
    });
    await f.done("  Full reply\n" + "x".repeat(MAX_REPLY_TEXT));
    const [run] = await f.runs();
    expect(run.status).toBe("ran");
    expect(run.trigger).toBe(manual ? "manual" : undefined);
    expect(run.response).toHaveLength(MAX_REPLY_TEXT);
    expect(run.webhookError).toBeUndefined();
    expect(f.fetch).toHaveBeenCalledExactlyOnceWith(
      webhookUrl,
      expect.objectContaining({
        body: JSON.stringify({
          scheduleName: f.saved.name,
          agentName: "Current name",
          prompt: run.prompt,
          response: run.response,
          timestamp: run.finishedAt,
        }),
        headers: { "Content-Type": "application/json", "X-Loom-Secret": "test-secret" },
        redirect: "manual",
      }),
    );
    await f.done("Duplicate done");
    expect(f.fetch).toHaveBeenCalledOnce();
    expect(await f.runs()).toHaveLength(1);
  },
);
it("stores outputError and webhookError separately after file output, notification and POST", async () => {
  const f = await outputFixture();
  await f.schedules.update(f.saved.id, {
    ...scheduleInput({ projectId: f.project.id, trigger: f.saved.trigger }),
    output: { ...f.saved.output, webhook: { url: webhookUrl } },
  });
  f.appendOutput.mockRejectedValue(new Error("private file error"));
  f.fetch.mockResolvedValue(new Response(null, { status: 500 }));
  await f.engine.start();
  await f.tick();
  await f.done();
  expect(await f.runs()).toMatchObject([
    {
      status: "ran",
      response: "Reply",
      outputError: S.schedules.output.writeError("notes/log.md"),
      webhookError: "HTTP 500",
    },
  ]);
  expect(f.writeRun).toHaveBeenCalledOnce();
  expect(f.appendOutput.mock.invocationCallOrder[0]).toBeLessThan(
    f.notify.mock.invocationCallOrder[0],
  );
  expect(f.notify.mock.invocationCallOrder[0]).toBeLessThan(f.fetch.mock.invocationCallOrder[0]);
  expect(f.fetch.mock.invocationCallOrder[0]).toBeLessThan(f.writeRun.mock.invocationCallOrder[0]);
});
it.each(["deleted agent", "unreadable agent", "runner error", "overlap", "catch-up"])(
  "never POSTs a skipped or failed run from %s",
  async (kind) => {
    const f = await fixture({ output: { webhook: { url: webhookUrl } } });
    if (kind === "deleted agent") await f.agents.delete("ada");
    if (kind === "unreadable agent")
      await fs.writeFile(join(root, "agents", "ada", "identity.json"), "broken");
    if (kind === "catch-up") f.isWindowOpen.mockReturnValue(false);
    await f.engine.start();
    await f.tick();
    if (kind === "runner error") {
      const id = [...f.callbacks.keys()][0];
      f.callbacks.get(id)!({ type: "error", sessionId: id, code: "failed" });
      await vi.waitFor(() => expect(f.onRunsChanged).toHaveBeenCalledOnce(), { interval: 1 });
    }
    if (kind === "overlap") await f.tick();
    expect(
      (await f.runs()).every((run) => run.status === "failed" || run.status === "skipped"),
    ).toBe(true);
    expect(await f.runs()).toHaveLength(1);
    expect(f.fetch).not.toHaveBeenCalled();
  },
);
it.each([false, true])(
  "quit aborts a pending POST and saves Stopped within the quit time limit, manual: %s",
  async (manual) => {
    const f = await fixture({ output: { webhook: { url: webhookUrl } } });
    f.fetch.mockReturnValue(new Promise(() => {}));
    await f.engine.start();
    if (manual) {
      await f.engine.runNow(f.saved.id);
      await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
    } else await f.tick();
    const done = f.done();
    await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledOnce(), { interval: 1 });
    expect((await f.engine.status(f.saved.id)).running).toBe(true);
    const before = Date.now();
    await f.engine.stop();
    await done;
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(f.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
    expect(await f.runs()).toMatchObject([
      { status: "ran", response: "Reply", webhookError: "Stopped" },
    ]);
    expect((await f.engine.status(f.saved.id)).running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("records a timed-out POST, releases the running status and preserves Ran", async () => {
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  f.fetch.mockReturnValue(new Promise(() => {}));
  await f.engine.start();
  await f.tick();
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({
    type: "done",
    sessionId: id,
    message: { id: "reply", role: "agent", text: "Reply", createdAt: new Date().toISOString() },
  });
  await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledOnce(), { interval: 1 });
  await vi.advanceTimersByTimeAsync(10_000);
  await vi.waitFor(() => expect(f.onRunsChanged).toHaveBeenCalledOnce(), { interval: 1 });
  expect(await f.runs()).toMatchObject([
    { status: "ran", webhookError: S.schedules.webhook.timeout },
  ]);
  expect((await f.engine.status(f.saved.id)).running).toBe(false);
  expect(f.fetch).toHaveBeenCalledOnce();
});
it("saves a successful completion after stop with a Stopped webhook error and no POST", async () => {
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  await f.engine.start();
  await f.tick();
  const stopping = f.engine.stop();
  await f.done();
  await stopping;
  expect(await f.runs()).toMatchObject([{ status: "ran", webhookError: "Stopped" }]);
  expect(f.fetch).not.toHaveBeenCalled();
});

it("uses the new URL and secret after an edit during a run, preserving the run schedule name", async () => {
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  await f.schedules.update(f.saved.id, {
    ...scheduleInput({ trigger: f.saved.trigger }),
    output: { webhook: { url: webhookUrl, secret: "old-secret" } },
  });
  await f.engine.start();
  await f.tick();
  const url = "https://new.example.test/result";
  await f.schedules.update(f.saved.id, {
    ...scheduleInput({ name: "Renamed", trigger: f.saved.trigger }),
    output: { webhook: { url, secret: "new-secret" } },
  });
  await f.done();
  expect(f.fetch).toHaveBeenCalledExactlyOnceWith(
    url,
    expect.objectContaining({
      headers: { "Content-Type": "application/json", "X-Loom-Secret": "new-secret" },
    }),
  );
  expect(JSON.parse(f.fetch.mock.calls[0][1]!.body as string).scheduleName).toBe(f.saved.name);
  expect((await f.runs())[0].webhookError).toBeUndefined();
});
it.each(["clear", "delete", "replace"])(
  "does not send or record a webhook error when the schedule changes during a run: %s",
  async (change) => {
    const f = await fixture({ output: { webhook: { url: webhookUrl } } });
    const write = vi.spyOn(f.schedules, "writeRun");
    await f.engine.start();
    await f.tick();
    if (change === "clear")
      await f.schedules.update(f.saved.id, scheduleInput({ trigger: f.saved.trigger }));
    else {
      await f.schedules.delete(f.saved.id);
      if (change === "replace")
        await f.schedules.create(
          scheduleInput({ trigger: f.saved.trigger, output: { webhook: { url: webhookUrl } } }),
        );
    }
    const id = [...f.callbacks.keys()][0];
    f.callbacks.get(id)!({
      sessionId: id,
      type: "done",
      message: { id: "reply", role: "agent", text: "Reply", createdAt: new Date().toISOString() },
    });
    await vi.waitFor(async () => expect((await f.engine.status(f.saved.id)).running).toBe(false), {
      interval: 1,
    });
    expect(f.fetch).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0][1]).not.toHaveProperty("webhookError");
    const runs = await f.runs();
    expect(runs).toHaveLength(change === "clear" ? 1 : 0);
  },
);
it("records secret missing for a saved marker without a keychain entry and sends nothing", async () => {
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  await f.schedules.update(f.saved.id, {
    ...scheduleInput({ trigger: f.saved.trigger }),
    output: { webhook: { url: webhookUrl, secret: "test-secret" } },
  });
  await f.keychain.delete(`schedule-webhook:${f.saved.id}`);
  await f.engine.start();
  await f.tick();
  await f.done();
  expect(await f.runs()).toMatchObject([
    { status: "ran", webhookError: S.schedules.webhook.missing },
  ]);
  expect(f.fetch).not.toHaveBeenCalled();
});

it("holds scheduled file, webhook, and notification delivery until one approval", async () => {
  const { HeldStore } = await import("../src/guardrails/held-store.js");
  const f = await fixture();
  const outputRoot = await fs.mkdtemp(join(tmpdir(), "loom-guardrails-output-"));
  outputFolders.push(outputRoot);
  const project = await f.projects.create({ name: "App", type: "code", localPath: outputRoot });
  await f.schedules.update(
    f.saved.id,
    scheduleInput({
      projectId: project.id,
      trigger: f.saved.trigger,
      output: { file: "report.md", notify: true, webhook: { url: "https://example.com/hook" } },
    }),
  );
  const held = new HeldStore(root, f.sessions);
  await held.initialize();
  const engine = createScheduler({ ...f, held });
  engines.push(engine);
  await engine.start();
  await engine.runNow(f.saved.id);
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({
    type: "done",
    sessionId: id,
    message: {
      id: "reply",
      role: "agent",
      text: "private output",
      createdAt: new Date().toISOString(),
      guardrail: { rules: ["Private"], held: true },
    },
  });
  await vi.waitFor(() => expect(f.onRunsChanged).toHaveBeenCalledWith(f.saved.id), { interval: 1 });
  expect(await f.runs()).toMatchObject([
    { status: "held", guardrail: { held: true, rules: ["Private"] } },
  ]);
  expect(f.appendOutput).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
  const [item] = await held.list();
  const reopened = new HeldStore(root, f.sessions);
  await reopened.initialize();
  expect(await reopened.list()).toHaveLength(1);
  expect(await reopened.approve(item.id, engine.deliverHeld)).toEqual({ ok: true });
  expect(f.appendOutput).toHaveBeenCalledOnce();
  expect(f.fetch).toHaveBeenCalledOnce();
  expect(f.notify).toHaveBeenCalledOnce();
  expect(await fs.readFile(join(outputRoot, "report.md"), "utf8")).toContain("private output");
  expect(await reopened.list()).toEqual([]);
  await expect(reopened.approve(item.id, engine.deliverHeld)).rejects.toMatchObject({
    code: "invalid",
  });
  expect(f.appendOutput).toHaveBeenCalledOnce();
  expect(f.fetch).toHaveBeenCalledOnce();
  expect(f.notify).toHaveBeenCalledOnce();
});

it("approves a held webhook after renaming or pausing, but rejects a changed target", async () => {
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  const schedule = (await f.schedules.get(f.saved.id))!;
  const item = {
    id: "held",
    agentId: "ada",
    agentName: "Ada",
    source: schedule.name,
    createdAt: scheduleDate,
    response: "Private",
    rules: ["Private"],
    schedule,
    deliveries: { webhook: "pending" as const },
  };
  await f.schedules.update(
    schedule.id,
    scheduleInput({
      name: "Renamed",
      enabled: false,
      trigger: schedule.trigger,
      output: { webhook: { url: webhookUrl } },
    }),
  );
  expect(await f.engine.deliverHeld(item, "webhook")).toBeUndefined();
  expect(f.fetch).toHaveBeenCalledOnce();
  await f.schedules.update(
    schedule.id,
    scheduleInput({
      name: "Renamed",
      enabled: false,
      trigger: schedule.trigger,
      output: { webhook: { url: "https://example.com/other" } },
    }),
  );
  expect(await f.engine.deliverHeld(item, "webhook")).toBe(S.schedules.webhook.missing);
  expect(f.fetch).toHaveBeenCalledOnce();
});

it("retries a held webhook when the schedule lookup fails before sending", async () => {
  const { HeldStore } = await import("../src/guardrails/held-store.js");
  const f = await fixture({ output: { webhook: { url: webhookUrl } } });
  const schedule = (await f.schedules.get(f.saved.id))!;
  const held = new HeldStore(root);
  await held.initialize();
  const item = await held.add({
    agentId: schedule.agentId,
    agentName: "Ada",
    source: schedule.name,
    createdAt: scheduleDate,
    response: "private",
    rules: ["Private"],
    schedule,
  });
  const lookup = vi.spyOn(f.schedules, "get").mockRejectedValueOnce(new Error("unavailable"));
  expect(await held.approve(item.id, f.engine.deliverHeld)).toEqual({
    ok: false,
    error: S.schedules.webhook.network,
  });
  expect((await held.list())[0].deliveries.webhook).toBe("pending");
  expect(f.fetch).not.toHaveBeenCalled();
  lookup.mockRestore();
  expect(await held.approve(item.id, f.engine.deliverHeld)).toEqual({ ok: true });
  expect(f.fetch).toHaveBeenCalledOnce();
});
