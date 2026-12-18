import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { SessionFileStore } from "../src/session-files.js";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { createScheduler, SCHEDULE_TIMEOUT_MS } from "../src/scheduler.js";
import { createSessionRunner } from "../src/session-runner.js";
import { MAX_REPLY_TEXT, type SessionEvent, type SessionInput, type SessionErrorCode } from "../src/sessions/session.js";
import type { ScheduleInput } from "../src/schedules/schedule.js";
import { MINUTE } from "../src/schedules/slots.js";
import { S } from "../src/strings.js";
import { deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import { claudeFixture, codexFixture, geminiFixture, sessionSpawnFixture } from "./cli-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

let root: string;
const engines: ReturnType<typeof createScheduler>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-scheduler-"));
  vi.useFakeTimers(); vi.setSystemTime(scheduleDate);
});
afterEach(async () => {
  engines.splice(0).forEach((engine) => engine.stop());
  vi.useRealTimers(); vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(input: Partial<ScheduleInput> = {}) {
  const agents = new AgentFileStore(root, fakeKeychain(), join(root, "home")); await agents.initialize();
  await agents.save(draft());
  const projects = new ProjectFileStore(root, (id) => agents.has(id)); await projects.initialize();
  const schedules = new ScheduleFileStore(root); await schedules.initialize();
  const saved = await schedules.create(scheduleInput({ trigger: { kind: "interval", every: 1, unit: "minutes" }, ...input }));
  const sessions = new SessionFileStore(root); await sessions.initialize();
  const state = new SchedulerStateStore(root); await state.initialize();
  const callbacks = new Map<string, (event: SessionEvent) => void>();
  const send = vi.fn<ReturnType<typeof createSessionRunner>["send"]>(async (_id, input, emit, call) => {
    const request = input as SessionInput;
    const session = await sessions.create({ ...request, agentName: "Ada", agentBackend: "claude", title: call?.title });
    callbacks.set(session.id, emit);
    emit({ type: "started", sessionId: session.id });
    return { sessionId: session.id };
  });
  const runner = { send };
  const onSessionEvent = vi.fn(); const onRunsChanged = vi.fn(); const isWindowOpen = vi.fn(() => true);
  const options = { agents, projects, schedules, runner, state, onSessionEvent, onRunsChanged, isWindowOpen };
  const engine = createScheduler(options); engines.push(engine);
  async function tick(minutes = 1) {
    vi.setSystemTime(Date.now() + (minutes - 1) * MINUTE);
    await vi.advanceTimersToNextTimerAsync();
    const at = Date.now();
    await vi.waitFor(async () => expect(await state.get()).toBe(new Date(at).toISOString()), { interval: 1 });
  }
  async function done(response = "Reply", index = 0) {
    const id = [...callbacks.keys()][index];
    callbacks.get(id)!({ sessionId: id, type: "done", message: { id: "reply", role: "agent", text: response, createdAt: new Date().toISOString() } });
    await vi.waitFor(() => expect(onRunsChanged).toHaveBeenCalledWith(saved.id), { interval: 1 });
    return id;
  }
  return { ...options, sessions, saved, engine, callbacks, tick, done, runs: () => schedules.listRuns(saved.id) };
}
it("fires a new normal session with the schedule agent, project, prompt, title and per-call cap", async () => {
  const f = await fixture({ name: "Scheduled review" });
  const project = await f.projects.create({ name: "App", type: "code", localPath: root });
  await f.schedules.update(f.saved.id, scheduleInput({ name: f.saved.name, projectId: project.id, trigger: f.saved.trigger }));
  await f.engine.start(); await f.tick();
  expect(f.runner.send).toHaveBeenCalledExactlyOnceWith(null,
    { agentId: "ada", projectId: project.id, text: f.saved.prompt }, expect.any(Function),
    { timeoutMs: SCHEDULE_TIMEOUT_MS, title: expect.stringMatching(/^Scheduled review · /) });
  const [session] = await f.sessions.list();
  expect(session.title.length).toBeLessThanOrEqual(60);
  expect(f.onSessionEvent).toHaveBeenCalledWith({ type: "started", sessionId: session.id });
  expect((await f.sessions.get(session.id)).messages).toMatchObject([{ role: "user", text: f.saved.prompt }]);
  const id = await f.done("x".repeat(MAX_REPLY_TEXT + 1));
  expect(await f.runs()).toMatchObject([{ status: "ran", response: "x".repeat(MAX_REPLY_TEXT), sessionId: id }]);
  await f.sessions.clear(); expect(await f.sessions.list()).toEqual([]);
  expect(await f.runs()).toHaveLength(1);
});
it("trims a scheduled title to 60 characters", async () => {
  const f = await fixture({ name: "Long schedule name ".repeat(4) });
  await f.engine.start(); await f.tick();
  expect((await f.sessions.list())[0].title).toHaveLength(60);
});
it("never fires disabled schedules and rereads a schedule before starting it", async () => {
  const f = await fixture({ enabled: false }); await f.engine.start(); await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  await f.schedules.setEnabled(f.saved.id, true);
  const list = f.schedules.list.bind(f.schedules);
  vi.spyOn(f.schedules, "list").mockImplementationOnce(async () => {
    const result = await list(); await f.schedules.setEnabled(f.saved.id, false); return result;
  });
  await f.tick(); expect(f.runner.send).not.toHaveBeenCalled(); expect(await f.runs()).toEqual([]);
});
it.each(["agent", "project"] as const)("logs a deleted %s as Skipped", async (kind) => {
  const f = await fixture(kind === "project" ? { projectId: "deleted-project" } : {});
  if (kind === "agent") await f.agents.delete("ada");
  await f.engine.start(); await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "skipped", reason: kind === "agent" ? "Agent deleted" : "Project deleted" }]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it.each(["agent", "project", "local path"])("logs an unusable %s as Failed", async (kind) => {
  const f = await fixture();
  if (kind === "agent") await fs.writeFile(join(root, "agents", "ada", "identity.json"), "broken");
  else {
    const project = await f.projects.create({ name: "App", type: "code", localPath: join(root, "missing") });
    await f.schedules.update(f.saved.id, scheduleInput({ projectId: project.id, trigger: f.saved.trigger }));
    if (kind === "project") await fs.writeFile(join(root, "projects", project.id, "project.json"), "broken");
  }
  await f.engine.start(); await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "failed", error: kind === "agent" ? "Agent folder not usable" : "Project folder not usable" }]);
});
it("skips overlapping slots, then allows another run after completion", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick(); await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "skipped", reason: "Still running" }]);
  await f.done(); await f.tick();
  expect(f.runner.send).toHaveBeenCalledTimes(2);
});
it("limits all schedules to two concurrent runs without queueing", async () => {
  const f = await fixture();
  const other = await f.schedules.create(scheduleInput({ name: "Second", trigger: f.saved.trigger }));
  const third = await f.schedules.create(scheduleInput({ name: "Third", trigger: f.saved.trigger }));
  await f.engine.start(); await f.tick();
  expect(f.runner.send).toHaveBeenCalledTimes(2);
  expect(await f.schedules.listRuns(other.id)).toEqual([]);
  expect(await f.schedules.listRuns(third.id)).toMatchObject([{ status: "skipped", reason: "Too many scheduled runs at once" }]);
});
it("fires once for several slots in one tick and aggregates the older slots", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick(2);
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(await f.runs()).toMatchObject([{ status: "skipped", startedAt: "2026-12-16T12:01:00.000Z", reason: expect.stringContaining("1 missed run (tick delayed)") }]);
});
it("records now on first launch without catch-up", async () => {
  const f = await fixture(); vi.setSystemTime(Date.now() + 12 * 60 * MINUTE);
  await f.engine.start();
  expect(await f.state.get()).toBe(new Date().toISOString());
  expect(await f.runs()).toEqual([]); expect(f.runner.send).not.toHaveBeenCalled();
});
it("logs one counted window-closed gap per enabled schedule on launch", async () => {
  const f = await fixture();
  const second = await f.schedules.create(scheduleInput({ name: "Second", trigger: f.saved.trigger }));
  const disabled = await f.schedules.create(scheduleInput({ name: "Disabled", enabled: false, trigger: f.saved.trigger }));
  await f.state.set(scheduleDate); vi.setSystemTime(Date.now() + 12 * MINUTE);
  await f.engine.start();
  for (const id of [f.saved.id, second.id]) {
    expect(await f.schedules.listRuns(id)).toMatchObject([{ status: "skipped", reason: expect.stringContaining("12 missed runs (window closed)") }]);
  }
  expect(await f.schedules.listRuns(disabled.id)).toEqual([]); expect(f.runner.send).not.toHaveBeenCalled();
});
it("caps long gaps at 10,000+ and labels sleep gaps without running them late", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick(20_000);
  expect(await f.runs()).toMatchObject([{ status: "skipped", reason: expect.stringContaining("10,000+ missed runs (computer asleep)") }]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it("reports a three-minute sleep gap with the exact count and resumes on the next slot", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick(3);
  expect(await f.runs()).toMatchObject([{ reason: expect.stringContaining("3 missed runs (computer asleep)") }]);
  await f.tick(); expect(f.runner.send).toHaveBeenCalledOnce();
});
it("does not run with a closed window", async () => {
  const f = await fixture(); await f.engine.start(); f.isWindowOpen.mockReturnValue(false); await f.tick();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.runs()).toMatchObject([{ reason: expect.stringContaining("1 missed run (window closed)") }]);
});
it("does not tick after stopping, including during a pending list", async () => {
  const f = await fixture(); await f.engine.start();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.list>>>();
  const list = vi.spyOn(f.schedules, "list").mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(MINUTE); expect(list).toHaveBeenCalledOnce();
  f.engine.stop(); pending.resolve([f.saved]); await vi.advanceTimersByTimeAsync(10 * MINUTE);
  expect(list).toHaveBeenCalledOnce(); expect(f.runner.send).not.toHaveBeenCalled();
  expect(await f.state.get()).toBe(scheduleDate);
  await f.engine.start(); expect(vi.getTimerCount()).toBe(0);
});
it("skips concurrent ticks and keeps the completed tick time for gap accounting", async () => {
  const f = await fixture(); await f.engine.start();
  const pending = deferred<Awaited<ReturnType<typeof f.schedules.list>>>();
  const list = vi.spyOn(f.schedules, "list").mockReturnValueOnce(pending.promise);
  await vi.advanceTimersByTimeAsync(3 * MINUTE); expect(list).toHaveBeenCalledOnce();
  expect(await f.state.get()).toBe(scheduleDate);
  pending.resolve([]);
  await vi.waitFor(async () => expect(await f.state.get()).toBe("2026-12-16T12:01:00.000Z"), { interval: 1 });
  await f.tick(); expect(await f.runs()).toMatchObject([{ reason: expect.stringContaining("3 missed runs (computer asleep)") }]);
});
it("survives a tick failure and retries at the next aligned minute", async () => {
  const f = await fixture(); vi.setSystemTime(Date.now() + 25_000); await f.engine.start();
  vi.spyOn(f.schedules, "list").mockRejectedValueOnce(new Error("private failure"));
  await vi.advanceTimersByTimeAsync(35_000);
  expect(await f.state.get()).toBe("2026-12-16T12:00:25.000Z");
  await f.tick(); expect(f.runner.send).toHaveBeenCalledOnce();
});
it.each(["notConnected", "notInstalled", "unsupported", "failed", "timeout", "busy"] satisfies SessionErrorCode[])("maps runner %s errors to plain Failed reasons", async (code) => {
  const f = await fixture();
  f.runner.send.mockImplementationOnce(async (_id, _input, emit) => {
    emit({ type: "error", sessionId: "failed-session", code }); return { sessionId: "failed-session" };
  });
  await f.engine.start(); await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "failed", sessionId: "failed-session", error: code === "busy" ? S.schedules.reasons.failed : S.schedules.reasons[code] }]);
});
it.each(["unsupported", "storage"])("logs send setup %s failures", async (kind) => {
  const f = await fixture();
  if (kind === "unsupported") f.runner.send.mockResolvedValueOnce({ error: "unsupported" });
  else f.runner.send.mockRejectedValueOnce(new Error("private details"));
  await f.engine.start(); await f.tick();
  expect(await f.runs()).toMatchObject([{ status: "failed", error: kind === "unsupported" ? "Backend not supported" : "Run failed" }]);
});
it("continues a running turn after disabling and never recreates a schedule deleted mid-run", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick();
  await f.schedules.setEnabled(f.saved.id, false); await f.tick();
  await f.schedules.delete(f.saved.id);
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({ type: "error", sessionId: id, code: "failed" });
  await f.schedules.listRuns(f.saved.id);
  expect(await fs.readdir(join(root, "schedules"))).toEqual([]);
  expect(f.onRunsChanged).not.toHaveBeenCalled(); expect(f.runner.send).toHaveBeenCalledOnce();
});
it("stores completion after disabling without firing another session", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick();
  await f.schedules.setEnabled(f.saved.id, false); await f.tick(); await f.done();
  expect(await f.runs()).toMatchObject([{ status: "ran" }]); expect(f.runner.send).toHaveBeenCalledOnce();
});
it("uses the real runner with fake spawn and fails exactly at the scheduled 15-minute cap", async () => {
  const f = await fixture();
  const claude = claudeFixture(); const codex = codexFixture(); const gemini = geminiFixture(); const child = sessionSpawnFixture();
  vi.spyOn(claude.cli, "status").mockResolvedValue({ installed: true, signedIn: true, tokenSaved: false });
  const runner = createSessionRunner({ agents: f.agents, projects: f.projects, sessions: f.sessions,
    claudeCli: claude.cli, codexCli: codex.cli, geminiCli: gemini.cli,
    workspace: await f.sessions.ensureWorkspace(), spawn: child.start, kill: vi.fn<typeof process.kill>(() => true) });
  const engine = createScheduler({ ...f, runner }); engines.push(engine);
  await engine.start(); await f.tick();
  await vi.waitFor(() => expect(child.start).toHaveBeenCalledOnce(), { interval: 1 });
  await f.schedules.setEnabled(f.saved.id, false);
  await vi.advanceTimersByTimeAsync(14 * MINUTE);
  expect(await f.runs()).toEqual([]);
  await vi.advanceTimersByTimeAsync(MINUTE);
  await vi.waitFor(async () => expect(await f.runs()).toMatchObject([{ status: "failed", error: "Timed out after 15 minutes", sessionId: expect.any(String) }]), { interval: 1 });
  runner.stopAll();
});
it("continues evaluating other schedules after one read fails without repeating their slots", async () => {
  const f = await fixture(); const second = await f.schedules.create(scheduleInput({ name: "Second", trigger: f.saved.trigger }));
  const get = f.schedules.get.bind(f.schedules);
  vi.spyOn(f.schedules, "get").mockImplementation(async (id) => {
    if (id === f.saved.id) throw new Error("read failed");
    return get(id);
  });
  await f.engine.start();
  await vi.advanceTimersByTimeAsync(MINUTE);
  await vi.waitFor(() => expect(f.runner.send).toHaveBeenCalledOnce(), { interval: 1 });
  await f.runner.send.mock.results[0].value;
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(MINUTE);
  await vi.waitFor(async () => expect(await f.schedules.listRuns(second.id)).toHaveLength(1), { interval: 1 });
  expect(await f.schedules.listRuns(second.id)).toMatchObject([{ startedAt: "2026-12-16T12:02:00.000Z", reason: "Still running" }]);
});
it("treats corrupt persisted scheduler state as first launch", async () => {
  const f = await fixture(); await fs.writeFile(join(root, "scheduler.json"), "corrupt");
  vi.setSystemTime(Date.now() + 60 * MINUTE); await f.engine.start();
  expect(await f.runs()).toEqual([]); expect(await f.state.get()).toBe(new Date().toISOString());
});
it("does not repeat a cron slot if state persistence fails or the clock moves backwards", async () => {
  const f = await fixture({ trigger: { kind: "cron", expression: "* * * * *" } });
  await f.engine.start();
  vi.spyOn(f.state, "set").mockRejectedValueOnce(new Error("write failed"));
  await vi.advanceTimersByTimeAsync(MINUTE);
  await vi.waitFor(() => expect(f.runner.send).toHaveBeenCalledOnce(), { interval: 1 });
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1), { interval: 1 });
  await f.done();
  vi.setSystemTime("2026-12-16T12:00:00.000Z"); await f.tick();
  expect(f.runner.send).toHaveBeenCalledOnce(); expect(await f.runs()).toHaveLength(1);
});
it("waits for cancelled scheduled turns to finish their log writes during shutdown", async () => {
  const f = await fixture(); await f.engine.start(); await f.tick();
  const blocked = deferred(); const write = f.schedules.writeRun.bind(f.schedules);
  const writing = vi.spyOn(f.schedules, "writeRun").mockImplementation(async (...args) => { await blocked.promise; return write(...args); });
  let stopped = false;
  const stopping = f.engine.stop().then(() => { stopped = true; });
  const id = [...f.callbacks.keys()][0];
  f.callbacks.get(id)!({ type: "error", sessionId: id, code: "failed" });
  await vi.waitFor(() => expect(writing).toHaveBeenCalledOnce(), { interval: 1 });
  expect(stopped).toBe(false); expect(vi.getTimerCount()).toBe(0);
  blocked.resolve(); await stopping;
  expect(await f.runs()).toMatchObject([{ status: "failed", error: "Run failed", sessionId: id }]);
});
