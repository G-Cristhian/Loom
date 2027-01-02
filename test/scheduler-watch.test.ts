import fs from "node:fs/promises";
import { EventEmitter } from "node:events";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createScheduler, SCHEDULE_TIMEOUT_MS } from "../src/scheduler.js";
import { SchedulerStateStore } from "../src/scheduler-state.js";
import { normalizeScheduleRun } from "../src/schedules/schedule-validation.js";
import type { SavedSchedule, ScheduleRun, ScheduleTrigger } from "../src/schedules/schedule.js";
import type { SessionEvent, SessionInput } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { savedAgent } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

type Options = Parameters<typeof createScheduler>[0];
let root: string;
const engines: ReturnType<typeof createScheduler>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-scheduler-watch-"));
  vi.useFakeTimers();
  vi.setSystemTime(scheduleDate);
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.stop()));
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const folder = join(root, "inbox");
  await fs.mkdir(folder);
  const state = new SchedulerStateStore(root);
  await state.initialize();
  const saved: SavedSchedule = {
    ...scheduleInput({
      prompt: "Read {{file}}, then check {{file}}.",
      trigger: { kind: "watch", folder },
    }),
    id: "review",
    createdAt: scheduleDate,
    updatedAt: scheduleDate,
  };
  const items = new Map([[saved.id, saved]]);
  const logs: { id: string; run: ScheduleRun }[] = [];
  const callbacks: ((event: SessionEvent) => void)[] = [];
  const handles: (EventEmitter & { close: ReturnType<typeof vi.fn> })[] = [];
  const hints = new Map<string, () => void>();
  const onStatusChanged = vi.fn();
  const onRunsChanged = vi.fn();
  const send = vi.fn<Options["runner"]["send"]>(async (_id, _input, callback) => {
    callbacks.push(callback);
    return { sessionId: `session-${callbacks.length}` };
  });
  const options: Options = {
    state,
    isWindowOpen: () => true,
    onStatusChanged,
    onRunsChanged,
    schedules: {
      list: async () => [...items.values()].map((item) => structuredClone(item)),
      get: async (id) =>
        items.has(id as string) ? structuredClone(items.get(id as string)) : undefined,
      writeRun: async (id, run) => {
        logs.push({ id: id as string, run: normalizeScheduleRun(run) });
        return true;
      },
      webhookTarget: async () => ({ url: "https://example.test/hook" }),
    },
    runner: { send },
    agents: { get: async () => savedAgent() },
    projects: { get: async () => undefined },
    appendOutput: vi.fn(async () => {}),
    notify: vi.fn(),
    fetch: vi.fn(async () => new Response(null, { status: 204 })),
    watchFs: {
      readdir: (path) => fs.readdir(path),
      stat: (path) => fs.stat(path),
      lstat: (path) => fs.lstat(path),
      watch: (path, listener) => {
        hints.set(path, listener);
        const handle = Object.assign(new EventEmitter(), { close: vi.fn() });
        handles.push(handle);
        return handle;
      },
    },
  };
  let engine = createScheduler(options);
  engines.push(engine);
  async function advance(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    await engine.idle();
    await vi.advanceTimersByTimeAsync(0);
  }
  async function add(name: string, time = Date.now()) {
    const path = join(folder, name);
    await fs.writeFile(path, "new");
    await fs.utimes(path, time / 1000, time / 1000);
    return path;
  }
  async function detect() {
    hints.get(folder)?.();
    await advance(1000);
    await advance(1000);
  }
  async function done(index: number, error = false) {
    callbacks[index](
      error
        ? { type: "error", code: "timeout", sessionId: `session-${index + 1}` }
        : {
            type: "done",
            sessionId: `session-${index + 1}`,
            message: {
              id: "reply",
              role: "agent",
              text: "Reply",
              createdAt: new Date().toISOString(),
            },
          },
    );
    await advance();
  }
  async function restart() {
    await engine.stop();
    engine = createScheduler(options);
    engines.push(engine);
    await engine.start();
    return engine;
  }
  async function edit(change: Partial<SavedSchedule>) {
    Object.assign(saved, change, { updatedAt: new Date(Date.now() + 1).toISOString() });
    await engine.scheduleChanged(saved.id);
    await engine.idle();
  }
  return {
    engine,
    options,
    folder,
    state,
    saved,
    items,
    logs,
    send,
    handles,
    hints,
    callbacks,
    advance,
    add,
    detect,
    done,
    restart,
    edit,
    onStatusChanged,
    onRunsChanged,
  };
}
it("substitutes every token literally, records the path, and keeps all output routing and the timeout", async () => {
  const f = await fixture();
  f.saved.output = { file: "out.md", notify: true, webhook: { url: "https://example.test/hook" } };
  await f.engine.start();
  const file = await f.add("$&file.pdf");
  await f.detect();
  expect(f.send).toHaveBeenCalledExactlyOnceWith(
    null,
    { agentId: "ada", projectId: undefined, text: `Read ${file}, then check ${file}.` },
    expect.any(Function),
    { timeoutMs: SCHEDULE_TIMEOUT_MS, title: expect.any(String) },
  );
  expect((await f.state.get()).watches?.review.seen).toEqual(["$&file.pdf"]);
  await f.done(0);
  expect(f.logs[0].run).toMatchObject({
    file,
    prompt: `Read ${file}, then check ${file}.`,
    status: "ran",
    response: "Reply",
    sessionId: "session-1",
  });
  expect(f.options.appendOutput).toHaveBeenCalledOnce();
  expect(f.options.notify).toHaveBeenCalledOnce();
  expect(f.options.fetch).toHaveBeenCalledOnce();
  const body = JSON.parse(vi.mocked(f.options.fetch!).mock.calls[0][1]!.body as string);
  expect(body.prompt).toBe(`Read ${file}, then check ${file}.`);
});
it("runs one file at a time in mtime order and advances after a timeout", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.add("a.pdf", Date.now() + 10);
  await f.add("z.pdf");
  await f.detect();
  expect(f.send).toHaveBeenCalledOnce();
  expect((f.send.mock.calls[0][1] as SessionInput).text).toContain("z.pdf");
  await f.done(0, true);
  expect(f.logs[0].run).toMatchObject({
    status: "failed",
    error: S.schedules.reasons.timeout,
    file: join(f.folder, "z.pdf"),
  });
  expect(f.send).toHaveBeenCalledTimes(2);
  await f.done(1);
  expect(f.logs.map(({ run }) => basename(run.file!))).toEqual(["z.pdf", "a.pdf"]);
});
it("caps a batch at 20, marks overflow seen, and writes one skipped run", async () => {
  const f = await fixture();
  await f.engine.start();
  for (let i = 31; i >= 0; i--) await f.add(`${i}.pdf`, Date.now() + i * 1000);
  await f.detect();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.logs).toMatchObject([
    { run: { status: "skipped", reason: "12 new files skipped (too many at once)" } },
  ]);
  expect((await f.state.get()).watches?.review.seen).toHaveLength(32);
  for (let i = 0; i < 20; i++) await f.done(i);
  expect(f.send).toHaveBeenCalledTimes(20);
  expect(f.logs.filter(({ run }) => run.file).map(({ run }) => basename(run.file!))).toEqual(
    Array.from({ length: 20 }, (_, i) => `${i}.pdf`),
  );
  await f.advance(31_000);
  expect(f.send).toHaveBeenCalledTimes(20);
  expect(f.logs.filter(({ run }) => run.status === "skipped")).toHaveLength(1);
});
it("preserves the two-run global limit while other watch queues wait", async () => {
  const f = await fixture();
  f.items.set("second", { ...f.saved, id: "second" });
  f.items.set("third", { ...f.saved, id: "third" });
  await f.engine.start();
  await f.add("new.pdf");
  await f.advance(30_000);
  await f.advance(1000);
  expect(f.send).toHaveBeenCalledTimes(2);
  await f.done(0);
  expect(f.send).toHaveBeenCalledTimes(3);
  await f.done(1);
  await f.done(2);
  expect(f.logs).toHaveLength(3);
});
it("disables Run now and has no next slot or missed runs", async () => {
  const f = await fixture();
  await f.state.set({ lastTick: "2020-01-01T00:00:00.000Z", skips: {} });
  await f.engine.start();
  expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: false, reason: "watch" });
  expect(await f.engine.skipNext(f.saved.id, scheduleDate)).toEqual({
    ok: false,
    reason: "noUpcomingSlot",
  });
  expect(await f.engine.status(f.saved.id)).toEqual({ running: false });
  expect(f.logs).toEqual([]);
  expect(f.send).not.toHaveBeenCalled();
});
it.each<ScheduleTrigger>([
  { kind: "interval", every: 1, unit: "minutes" },
  { kind: "cron", expression: "* * * * *" },
])("leaves tokens untouched for $kind schedules", async (trigger) => {
  const f = await fixture();
  f.saved.trigger = trigger;
  await f.engine.start();
  await f.advance(60_250);
  expect((f.send.mock.calls[0][1] as SessionInput).text).toBe(f.saved.prompt);
  await f.done(0);
  expect(f.logs[0].run).not.toHaveProperty("file");
});
it("baselines edits to the folder or pattern, while ordinary edits preserve seen names", async () => {
  const f = await fixture();
  await f.add("old.pdf");
  await f.engine.start();
  await f.add("pending.txt");
  await f.edit({ name: "Renamed" });
  expect((await f.state.get()).watches?.review.seen).toEqual(["old.pdf"]);
  await f.edit({ trigger: { kind: "watch", folder: f.folder, pattern: "*.txt" } });
  expect((await f.state.get()).watches?.review.seen).toEqual(["pending.txt"]);
  await f.advance(31_000);
  expect(f.send).not.toHaveBeenCalled();
  const folder = join(root, "other");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "already.txt"), "old");
  await f.edit({ trigger: { kind: "watch", folder, pattern: "*.txt" } });
  expect((await f.state.get()).watches?.review.seen).toEqual(["already.txt"]);
  expect(f.handles[0].close).toHaveBeenCalledOnce();
  expect(f.handles[1].close).toHaveBeenCalledOnce();
});
it("disable stops watching, re-enable resumes stored names, and edits while disabled reset the baseline", async () => {
  const f = await fixture();
  await f.add("old.pdf");
  await f.engine.start();
  await f.edit({ enabled: false });
  expect(f.handles[0].close).toHaveBeenCalledOnce();
  await f.add("disabled.pdf");
  await f.advance(31_000);
  expect(f.send).not.toHaveBeenCalled();
  await f.edit({ enabled: true });
  await f.advance(1000);
  expect(f.send).toHaveBeenCalledOnce();
  await f.done(0);
  await f.edit({ enabled: false });
  await f.add("before-edit.txt");
  await f.edit({ trigger: { kind: "watch", folder: f.folder, pattern: "*.txt" } });
  expect((await f.state.get()).watches).toBeUndefined();
  await f.edit({ enabled: true });
  await f.advance(1000);
  expect(f.send).toHaveBeenCalledOnce();
});
it("deletion drops state and stops the watcher; recreating an id starts a new baseline", async () => {
  const f = await fixture();
  await f.add("old.pdf");
  await f.engine.start();
  f.items.delete(f.saved.id);
  await f.engine.scheduleChanged(f.saved.id);
  expect(f.handles[0].close).toHaveBeenCalledOnce();
  expect((await f.state.get()).watches).toBeUndefined();
  await f.add("between.pdf");
  f.items.set(f.saved.id, f.saved);
  await f.engine.scheduleChanged(f.saved.id);
  await f.advance(1000);
  expect(f.send).not.toHaveBeenCalled();
  expect((await f.state.get()).watches?.review.seen).toEqual(["between.pdf", "old.pdf"]);
});
it("runs files added while closed after restart, without replaying older files", async () => {
  const f = await fixture();
  await f.add("old.pdf");
  await f.engine.start();
  await f.engine.stop();
  await f.add("offline.pdf");
  const restarted = await f.restart();
  await f.advance(1000);
  expect(f.send).toHaveBeenCalledOnce();
  await f.done(0);
  expect(f.logs[0].run.file).toBe(join(f.folder, "offline.pdf"));
  await restarted.stop();
});
it("reports safe watch errors through status and clears them after recovery", async () => {
  const f = await fixture();
  await fs.rmdir(f.folder);
  await f.engine.start();
  expect(await f.engine.status(f.saved.id)).toMatchObject({
    watchError: S.schedules.watch.missing,
  });
  await fs.mkdir(f.folder);
  await f.advance(60_000);
  expect(await f.engine.status(f.saved.id)).not.toHaveProperty("watchError");
  expect(f.onStatusChanged).toHaveBeenCalledWith(f.saved.id);
});
it("quit closes handles immediately and never starts queued files", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.add("a.pdf");
  await f.add("b.pdf");
  await f.detect();
  const stopping = f.engine.stop();
  expect(f.handles[0].close).toHaveBeenCalledOnce();
  f.callbacks[0]({ type: "error", code: "failed", sessionId: "session-1" });
  await stopping;
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.logs.map(({ run }) => run)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ status: "skipped", reason: S.schedules.watch.quitDiscarded(1) }),
      expect.objectContaining({ status: "failed", error: S.schedules.reasons.closedDuringRun }),
    ]),
  );
  expect(f.logs).toHaveLength(2);
});
it("rejects an oversized expanded prompt and preserves the file and template in history", async () => {
  const f = await fixture();
  f.saved.prompt = "{{file}}".repeat(2500);
  await f.engine.start();
  await f.add("large.pdf");
  await f.detect();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.logs[0].run).toMatchObject({
    prompt: f.saved.prompt,
    file: join(f.folder, "large.pdf"),
    status: "failed",
    error: S.schedules.watch.promptTooLong,
  });
});

it("retries a state write failure without queuing files or saving unqueued names on another tick", async () => {
  const f = await fixture();
  await f.engine.start();
  const save = f.state.set.bind(f.state);
  let reject = true;
  vi.spyOn(f.state, "set").mockImplementation(async (state) => {
    if (reject && state.watches?.review.seen.includes("new.pdf")) {
      reject = false;
      throw new Error("unwritable state");
    }
    await save(state);
  });
  await f.add("new.pdf");
  await f.detect();
  expect(f.send).not.toHaveBeenCalled();
  expect((await f.state.get()).watches?.review.seen).toEqual([]);
  await f.advance(60_000);
  expect(f.send).toHaveBeenCalledOnce();
  await f.done(0);
  expect((await f.state.get()).watches?.review.seen).toEqual(["new.pdf"]);
});
it("counts existing queued files against the cap while a run is active", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.add("first.pdf");
  await f.add("second.pdf");
  await f.detect();
  for (let i = 0; i < 30; i++) await f.add(`batch-${i}.pdf`);
  await f.detect();
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.logs[0].run).toMatchObject({
    status: "skipped",
    reason: "11 new files skipped (too many at once)",
  });
  for (let i = 0; i < 21; i++) await f.done(i);
  expect(f.send).toHaveBeenCalledTimes(21);
});
it("does not apply closed-window missed-slot behavior to file triggers", async () => {
  const f = await fixture();
  await f.engine.stop();
  f.options.isWindowOpen = () => false;
  const engine = await f.restart();
  await f.add("new.pdf");
  await f.detect();
  expect(f.send).toHaveBeenCalledOnce();
  await f.done(0);
  expect(f.logs[0].run.status).toBe("ran");
  await engine.stop();
});

it("scheduleChanged resolves while the first readdir remains pending", async () => {
  const f = await fixture();
  f.saved.enabled = false;
  await f.engine.start();
  let release!: (names: string[]) => void;
  vi.spyOn(f.options.watchFs!, "stat").mockResolvedValue(await fs.stat(f.folder));
  const read = vi.spyOn(f.options.watchFs!, "readdir").mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  vi.spyOn(f.state, "set").mockResolvedValue();
  f.saved.enabled = true;
  let resolved = false;
  const changing = f.engine.scheduleChanged(f.saved.id).then(() => {
    resolved = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  try {
    expect(read).toHaveBeenCalledOnce();
    expect(resolved).toBe(true);
  } finally {
    release([]);
    await changing;
    await f.engine.idle();
  }
});
it("runs queued files with the renamed schedule and updated prompt", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.add("a.pdf");
  await f.add("b.pdf");
  await f.detect();
  await f.edit({ name: "Renamed", prompt: "New prompt: {{file}}" });
  await f.done(0);
  expect(f.send.mock.calls[1][1]).toMatchObject({ text: `New prompt: ${join(f.folder, "b.pdf")}` });
  expect(f.send.mock.calls[1][3]?.title).toContain("Renamed");
  await f.done(1);
  expect(f.logs.filter(({ run }) => run.status === "skipped")).toEqual([]);
});
it("uses current watch settings when an ordinary edit lands during resource checks", async () => {
  const f = await fixture();
  await f.engine.start();
  const get = vi.spyOn(f.options.agents, "get").mockImplementationOnce(async () => {
    Object.assign(f.saved, {
      name: "Renamed during check",
      prompt: "Current {{file}}",
      updatedAt: new Date(Date.now() + 1).toISOString(),
    });
    return savedAgent();
  });
  await f.add("a.pdf");
  await f.add("b.pdf");
  await f.detect();
  expect(f.send.mock.calls[0][1]).toMatchObject({ text: `Current ${join(f.folder, "a.pdf")}` });
  expect(f.send.mock.calls[0][3]?.title).toContain("Renamed during check");
  expect(get).toHaveBeenCalledTimes(2);
  await f.done(0);
  await f.done(1);
  expect(f.logs).toHaveLength(2);
});
it.each(["disable", "pattern", "folder"])(
  "writes one skipped batch when a %s edit discards queued files",
  async (change) => {
    const f = await fixture();
    await f.engine.start();
    for (const name of ["a.pdf", "b.pdf", "c.pdf"]) await f.add(name);
    await f.detect();
    const trigger: ScheduleTrigger = {
      kind: "watch",
      folder: change === "folder" ? join(root, "other") : f.folder,
      pattern: "*.txt",
    };
    await f.edit(change === "disable" ? { enabled: false } : { trigger });
    expect(f.logs.map(({ run }) => run)).toEqual([
      expect.objectContaining({ status: "skipped", reason: S.schedules.watch.discarded(2) }),
    ]);
    await f.done(0);
    await f.advance(31_000);
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.logs.filter(({ run }) => run.status === "skipped")).toHaveLength(1);
  },
);
it("discards deleted schedules' queued files without writing skipped history", async () => {
  const f = await fixture();
  await f.engine.start();
  await f.add("a.pdf");
  await f.add("b.pdf");
  await f.detect();
  f.items.delete(f.saved.id);
  await f.engine.scheduleChanged(f.saved.id);
  expect(f.logs).toEqual([]);
  await f.done(0);
  expect(f.send).toHaveBeenCalledOnce();
});
