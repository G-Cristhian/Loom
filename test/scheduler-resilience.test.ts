import fs from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createScheduler } from "../src/scheduler.js";
import { MINUTE } from "../src/schedules/slots.js";
import type { SavedSchedule, ScheduleRun, ScheduleTrigger } from "../src/schedules/schedule.js";
import type { SessionEvent, SessionSendResult } from "../src/sessions/session.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

type Options = Parameters<typeof createScheduler>[0];
const anchor = Date.parse(scheduleDate);
const slotAt = (minutes: number) => new Date(anchor + minutes * MINUTE).toISOString();
const engines: ReturnType<typeof createScheduler>[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(anchor);
});
afterEach(() => {
  engines.splice(0).forEach((engine) => {
    void engine.stop();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fixture(savedTick?: string) {
  const saved: SavedSchedule = {
    ...scheduleInput({ trigger: { kind: "interval", every: 1, unit: "minutes" } }),
    id: "review",
    createdAt: scheduleDate,
    updatedAt: scheduleDate,
  };
  const items = [saved];
  const logs: { id: string; run: ScheduleRun }[] = [];
  const schedules = {
    webhookTarget: vi.fn<Options["schedules"]["webhookTarget"]>(async () => undefined),
    list: vi.fn<Options["schedules"]["list"]>(async () => items.map((item) => ({ ...item }))),
    get: vi.fn<Options["schedules"]["get"]>(async (id) => items.find((item) => item.id === id)),
    writeRun: vi.fn<Options["schedules"]["writeRun"]>(async (id, run) => {
      logs.push({ id: id as string, run });
      return true;
    }),
  };
  let savedState: Awaited<ReturnType<Options["state"]["get"]>> = { lastTick: savedTick, skips: {} };
  const state = {
    get: vi.fn(async () => structuredClone(savedState)),
    set: vi.fn(async (value: typeof savedState) => {
      savedState = structuredClone(value);
    }),
  };
  const agents = { get: vi.fn<Options["agents"]["get"]>(async () => savedAgent()) };
  const projects = { get: vi.fn<Options["projects"]["get"]>(async () => undefined) };
  let nextSession = 0;
  const runner = {
    send: vi.fn<Options["runner"]["send"]>(async (_id, _input, emit) => {
      const sessionId = `session-${++nextSession}`;
      emit({
        type: "done",
        sessionId,
        message: { id: "reply", role: "agent", text: "Reply", createdAt: new Date().toISOString() },
      });
      return { sessionId };
    }),
  };
  const setTimer = vi.fn((callback: () => void, delay: number) => setTimeout(callback, delay));
  const options = {
    schedules,
    state,
    agents,
    projects,
    runner,
    setTimer: setTimer as unknown as typeof setTimeout,
    isWindowOpen: () => true,
  };
  const engine = createScheduler(options);
  engines.push(engine);
  return {
    ...options,
    setTimer,
    options,
    engine,
    saved,
    items,
    logs,
    runs: (id = saved.id) => logs.filter((entry) => entry.id === id).map((entry) => entry.run),
  };
}
it("drops failed run writes while another schedule fires normally every minute", async () => {
  const f = fixture(scheduleDate);
  f.items.push({ ...f.saved, id: "second" });
  const write = f.schedules.writeRun.getMockImplementation()!;
  f.schedules.writeRun.mockImplementation(async (...args) => {
    if (args[0] === f.saved.id) throw new Error("broken runs folder");
    return write(...args);
  });
  vi.setSystemTime(anchor + MINUTE);
  await f.engine.start();
  for (let minute = 2; minute <= 4; minute++) {
    await vi.advanceTimersToNextTimerAsync();
    expect(f.runs("second").at(-1)).toMatchObject({
      status: "ran",
      startedAt: new Date(anchor + minute * MINUTE).toISOString(),
    });
  }
  expect(f.runs()).toEqual([]);
  expect(f.runs("second").map((run) => run.status)).toEqual(["skipped", "ran", "ran", "ran"]);
  expect(f.schedules.writeRun.mock.calls.filter(([id]) => id === f.saved.id)).toHaveLength(4);
  expect(f.state.get).toHaveBeenCalledOnce();
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:04:00.250Z");
});
it("keeps firing when scheduler.json is unwritable on first launch and retries each tick", async () => {
  const f = fixture();
  const save = f.state.set.getMockImplementation()!;
  f.state.set.mockRejectedValue(new Error("unwritable scheduler.json"));
  await f.engine.start();
  await vi.advanceTimersToNextTimerAsync();
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runs().map((run) => run.status)).toEqual(["ran", "ran"]);
  expect(f.state.set).toHaveBeenCalledTimes(3);
  expect(f.state.get).toHaveBeenCalledOnce();
  f.state.set.mockImplementation(save);
  await vi.advanceTimersToNextTimerAsync();
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:03:00.250Z");
  expect(f.runs().map((run) => run.status)).toEqual(["ran", "ran", "ran"]);
});
it.each(["stat", "access"] as const)(
  "fails a hung project %s after five seconds and keeps later ticks running",
  async (operation) => {
    const f = fixture();
    f.saved.projectId = "project";
    f.projects.get.mockResolvedValue({
      id: "project",
      name: "Project",
      type: "code",
      additionalContext: "",
      agents: [],
      contextFiles: [],
      createdAt: scheduleDate,
      localPath: "/tmp/loom-fake-project",
    });
    const stat = vi
      .spyOn(fs, "stat")
      .mockResolvedValue({ isDirectory: () => true } as Awaited<ReturnType<typeof fs.stat>>);
    const access = vi.spyOn(fs, "access").mockResolvedValue(undefined);
    if (operation === "stat") stat.mockReturnValueOnce(new Promise(() => {}));
    else access.mockReturnValueOnce(new Promise(() => {}));
    await f.engine.start();
    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.runs()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.runs()).toMatchObject([{ status: "failed", error: "Project folder not reachable" }]);
    await vi.advanceTimersToNextTimerAsync();
    expect(f.runs()).toMatchObject([
      { status: "failed" },
      { status: "ran", startedAt: "2026-12-16T12:02:00.000Z" },
    ]);
    expect(f.runner.send).toHaveBeenCalledOnce();
  },
);
it.each([1, 2])(
  "records wake-ups with 7 ms jitter while %s ticks are skipped during evaluation",
  async (skipped) => {
    const f = fixture();
    const listing = deferred<SavedSchedule[]>();
    await f.engine.start();
    f.schedules.list.mockClear();
    f.schedules.list.mockReturnValueOnce(listing.promise);
    expect(f.setTimer).toHaveBeenLastCalledWith(expect.any(Function), MINUTE + 250);
    await vi.advanceTimersToNextTimerAsync();
    vi.setSystemTime(Date.now() + 7);
    for (let i = 0; i < skipped; i++) await vi.advanceTimersToNextTimerAsync();
    expect(f.schedules.list).toHaveBeenCalledOnce();
    listing.resolve(f.items);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersToNextTimerAsync();
    expect(f.runs()).toMatchObject([
      { status: "ran", startedAt: "2026-12-16T12:01:00.000Z" },
      {
        status: "skipped",
        reason: expect.stringContaining(
          `${skipped} missed ${skipped === 1 ? "run" : "runs"} (tick delayed)`,
        ),
      },
      { status: "ran", startedAt: new Date(anchor + (skipped + 2) * MINUTE).toISOString() },
    ]);
  },
);
it("does not lose a slot when a timer wakes two milliseconds before the boundary", async () => {
  const f = fixture();
  f.setTimer.mockImplementationOnce((callback, delay) => setTimeout(callback, delay! - 252));
  await f.engine.start();
  await vi.advanceTimersToNextTimerAsync();
  expect(Date.now()).toBe(anchor + MINUTE - 2);
  expect(f.runner.send).not.toHaveBeenCalled();
  await vi.advanceTimersToNextTimerAsync();
  expect(Date.now()).toBe(anchor + MINUTE + 250);
  expect(f.runs()).toMatchObject([{ status: "ran", startedAt: "2026-12-16T12:01:00.000Z" }]);
});
it("logs a real ten-minute sleep gap and resumes on the next minute", async () => {
  const f = fixture();
  await f.engine.start();
  vi.setSystemTime(anchor + 9 * MINUTE);
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runs()).toMatchObject([
    { status: "skipped", reason: expect.stringContaining("10 missed runs (computer asleep)") },
  ]);
  expect(f.runner.send).not.toHaveBeenCalled();
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runs().at(-1)).toMatchObject({ status: "ran", startedAt: "2026-12-16T12:11:00.000Z" });
});
it("resets a saved tick more than five minutes ahead to first launch", async () => {
  const f = fixture(new Date(anchor + 5 * MINUTE + 1).toISOString());
  await f.engine.start();
  expect((await f.state.get()).lastTick).toBe(scheduleDate);
  expect(f.runs()).toEqual([]);
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runs()).toMatchObject([{ status: "ran", startedAt: "2026-12-16T12:01:00.000Z" }]);
});
it("does not reset a saved tick exactly five minutes ahead", async () => {
  const future = new Date(anchor + 5 * MINUTE).toISOString();
  const f = fixture(future);
  await f.engine.start();
  await vi.advanceTimersByTimeAsync(5 * MINUTE + 250);
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:05:00.250Z");
  expect(f.runner.send).not.toHaveBeenCalled();
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runner.send).toHaveBeenCalledOnce();
});
it.each(["created", "failed"])(
  "waits for send to confirm the session ID when setup is %s during quit",
  async (setup) => {
    const f = fixture();
    const sending = deferred<SessionSendResult>();
    let emit!: (event: SessionEvent) => void;
    f.runner.send.mockImplementationOnce((_id, _input, callback) => {
      emit = callback;
      return sending.promise;
    });
    await f.engine.start();
    await vi.advanceTimersToNextTimerAsync();
    const stopping = f.engine.stop();
    emit({ type: "error", sessionId: "temporary-id", code: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.runs()).toEqual([]);
    if (setup === "created") sending.resolve({ sessionId: "real-session" });
    else sending.reject(new Error("session was never created"));
    await stopping;
    expect(f.runs()).toMatchObject([{ status: "failed", error: "Loom was closed during the run" }]);
    expect(f.runs()[0].sessionId).toBe(setup === "created" ? "real-session" : undefined);
    expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z");
    const restarted = createScheduler(f.options);
    engines.push(restarted);
    vi.setSystemTime(anchor + MINUTE + 500);
    await restarted.start();
    expect(f.runs()).toHaveLength(1);
  },
);
it("saves the slot and logs shutdown when quitting during resource checks", async () => {
  const f = fixture();
  const checking = deferred<ReturnType<typeof savedAgent>>();
  f.agents.get.mockReturnValueOnce(checking.promise);
  await f.engine.start();
  await vi.advanceTimersToNextTimerAsync();
  const stopping = f.engine.stop();
  checking.resolve(savedAgent());
  await stopping;
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(f.runs()).toMatchObject([{ status: "failed", error: "Loom was closed during the run" }]);
  expect(f.runs()[0].sessionId).toBeUndefined();
  expect((await f.state.get()).lastTick).toBe("2026-12-16T12:01:00.250Z");
});
it.each([10_000, 10_001])("labels a launch gap of %s slots", async (count) => {
  const f = fixture(scheduleDate);
  vi.setSystemTime(anchor + count * MINUTE);
  await f.engine.start();
  expect(f.runs()[0].reason).toMatch(
    new RegExp(`^10,000${count > 10_000 ? "\\+" : ""} missed runs \\(window closed\\), `),
  );
});
it("shows one time for a single missed run", async () => {
  const f = fixture(scheduleDate);
  vi.setSystemTime(anchor + MINUTE);
  await f.engine.start();
  const time = new Date(anchor + MINUTE).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  expect(f.runs()[0].reason).toBe(`1 missed run (window closed), ${time}`);
});
it("only rereads schedules that have due slots", async () => {
  const f = fixture();
  f.saved.trigger = { kind: "interval", every: 1, unit: "hours" };
  await f.engine.start();
  f.schedules.list.mockClear();
  await vi.advanceTimersToNextTimerAsync();
  expect(f.schedules.list).toHaveBeenCalledOnce();
  expect(f.schedules.get).not.toHaveBeenCalled();
});
it("cleans skips from listed schedules without rereading files on every tick", async () => {
  const f = fixture();
  f.saved.trigger = { kind: "interval", every: 1, unit: "hours" };
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(60));
  f.schedules.get.mockClear();
  f.schedules.list.mockClear();
  await vi.advanceTimersToNextTimerAsync();
  expect(f.schedules.list).toHaveBeenCalledOnce();
  expect(f.schedules.get).not.toHaveBeenCalled();
  expect((await f.state.get()).skips[f.saved.id].slot).toBe(slotAt(60));
});
it.each([false, true])(
  "preserves a skip omitted from one list and writes nothing at its slot, get fails: %s",
  async (unreadable) => {
    const f = fixture();
    f.saved.trigger = { kind: "interval", every: 2, unit: "minutes" };
    await f.engine.start();
    await f.engine.skipNext(f.saved.id, slotAt(2));
    const runs = structuredClone(f.runs());
    f.schedules.list.mockResolvedValueOnce([]);
    f.schedules.get.mockClear();
    if (unreadable) f.schedules.get.mockRejectedValueOnce(new Error("temporary read failure"));
    await vi.advanceTimersToNextTimerAsync();
    expect(f.schedules.get).toHaveBeenCalledExactlyOnceWith(f.saved.id);
    expect((await f.state.get()).skips[f.saved.id].slot).toBe(slotAt(2));
    await vi.advanceTimersToNextTimerAsync();
    expect(f.runner.send).not.toHaveBeenCalled();
    expect(f.runs()).toEqual(runs);
    expect(f.schedules.writeRun).toHaveBeenCalledOnce();
    expect((await f.state.get()).skips).toEqual({});
  },
);
it.each([
  { kind: "hourly", trigger: { kind: "interval", every: 1, unit: "hours" }, minutes: 60 },
  { kind: "cron", trigger: { kind: "cron", expression: "*/2 * * * *" }, minutes: 2 },
] satisfies { kind: string; trigger: ScheduleTrigger; minutes: number }[])(
  "skips the named $kind slot and fires the following one",
  async ({ trigger, minutes }) => {
    const f = fixture();
    f.saved.trigger = trigger;
    await f.engine.start();
    expect(await f.engine.skipNext(f.saved.id, slotAt(minutes))).toEqual({
      ok: true,
      slot: slotAt(minutes),
    });
    await vi.advanceTimersByTimeAsync(minutes * MINUTE + 250);
    expect(f.runner.send).not.toHaveBeenCalled();
    expect(f.schedules.writeRun).toHaveBeenCalledOnce();
    expect((await f.state.get()).skips).toEqual({});
    await vi.advanceTimersByTimeAsync(minutes * MINUTE);
    expect(f.runner.send).toHaveBeenCalledOnce();
    expect(f.runs()).toMatchObject([
      { status: "skipped", trigger: "manual", startedAt: slotAt(minutes) },
      { status: "ran", startedAt: slotAt(2 * minutes) },
    ]);
    expect(f.runs()[1].trigger).toBeUndefined();
  },
);
it("does not fire slots calculated from a schedule edited after listing", async () => {
  const f = fixture();
  await f.engine.start();
  const list = f.schedules.list.getMockImplementation()!;
  f.schedules.list.mockImplementationOnce(async () => {
    const items = await list();
    f.saved.updatedAt = new Date().toISOString();
    f.saved.trigger = { kind: "interval", every: 1, unit: "hours" };
    return items;
  });
  await vi.advanceTimersToNextTimerAsync();
  expect(f.schedules.get).toHaveBeenCalledOnce();
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(f.runs()).toEqual([]);
});

it.each(["edit", "disable", "delete"])(
  "manual runs recheck deletion but continue through %s during resource checks",
  async (change) => {
    const f = fixture();
    await f.engine.start();
    const checking = deferred<ReturnType<typeof savedAgent>>();
    f.agents.get.mockReturnValueOnce(checking.promise);
    expect(await f.engine.runNow(f.saved.id)).toEqual({ ok: true });
    expect((await f.engine.status(f.saved.id)).running).toBe(true);
    if (change === "edit") {
      f.saved.updatedAt = new Date(anchor + 1000).toISOString();
      f.saved.prompt = "Edited prompt";
    } else if (change === "disable") f.saved.enabled = false;
    else f.items.splice(0);
    checking.resolve(savedAgent());
    await vi.advanceTimersByTimeAsync(0);
    if (change === "delete") {
      expect(f.runner.send).not.toHaveBeenCalled();
      expect(f.logs).toEqual([]);
    } else {
      expect(f.runner.send).toHaveBeenCalledOnce();
      expect(f.runs()).toMatchObject([{ trigger: "manual", status: "ran" }]);
    }
    expect((await f.engine.status(f.saved.id)).running).toBe(false);
  },
);
it("returns notRunning when quitting during the initial Run now read", async () => {
  const f = fixture();
  await f.engine.start();
  const reading = deferred<SavedSchedule>();
  f.schedules.get.mockReturnValueOnce(reading.promise);
  const result = f.engine.runNow(f.saved.id);
  const stopping = f.engine.stop();
  reading.resolve(f.saved);
  await stopping;
  expect(await result).toEqual({ ok: false, reason: "notRunning" });
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(f.logs).toEqual([]);
});
it("refuses Skip before start without loading state or schedules", async () => {
  const f = fixture();
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({
    ok: false,
    reason: "notRunning",
  });
  expect(f.state.get).not.toHaveBeenCalled();
  expect(f.state.set).not.toHaveBeenCalled();
  expect(f.schedules.get).not.toHaveBeenCalled();
  expect(f.logs).toEqual([]);
});
it.each([false, true])(
  "refuses Skip when quitting while it is pending, reading: %s",
  async (reading) => {
    const f = fixture();
    await f.engine.start();
    f.state.set.mockClear();
    f.schedules.list.mockClear();
    const pending = deferred<SavedSchedule>();
    f.schedules.get.mockReturnValueOnce(pending.promise);
    const result = f.engine.skipNext(f.saved.id, slotAt(1));
    if (reading)
      await vi.waitFor(() => expect(f.schedules.get).toHaveBeenCalledOnce(), { interval: 1 });
    const stopping = f.engine.stop();
    pending.resolve(f.saved);
    await stopping;
    expect(await result).toEqual({ ok: false, reason: "notRunning" });
    expect(f.state.set).not.toHaveBeenCalled();
    expect(f.schedules.writeRun).not.toHaveBeenCalled();
    expect(f.schedules.list).not.toHaveBeenCalled();
    expect(f.runner.send).not.toHaveBeenCalled();
  },
);
it("marks a manual run as closed when quitting during checks", async () => {
  const f = fixture();
  await f.engine.start();
  const checking = deferred<ReturnType<typeof savedAgent>>();
  f.agents.get.mockReturnValueOnce(checking.promise);
  await f.engine.runNow(f.saved.id);
  const stopping = f.engine.stop();
  checking.resolve(savedAgent());
  await stopping;
  expect(f.runs()).toMatchObject([
    { trigger: "manual", status: "failed", error: "Loom was closed during the run" },
  ]);
});
it.each([10_001, 10_002])(
  "applies the missed cap after excluding the skipped slot from %s slots",
  async (count) => {
    const f = fixture();
    await f.engine.start();
    await f.engine.skipNext(f.saved.id, slotAt(1));
    await f.engine.stop();
    vi.setSystemTime(anchor + count * MINUTE);
    const engine = createScheduler(f.options);
    engines.push(engine);
    await engine.start();
    expect(f.runs()[1]).toMatchObject({
      startedAt: new Date(anchor + 2 * MINUTE).toISOString(),
      reason: expect.stringContaining(`${count === 10_001 ? "10,000" : "10,000+"} missed runs`),
    });
    expect((await f.state.get()).skips).toEqual({});
  },
);
it("excludes a skipped last slot from both ends of a gap range", async () => {
  const f = fixture(scheduleDate);
  await f.state.set({
    lastTick: scheduleDate,
    skips: {
      [f.saved.id]: { slot: new Date(anchor + 3 * MINUTE).toISOString(), updatedAt: scheduleDate },
    },
  });
  vi.setSystemTime(anchor + 3 * MINUTE);
  await f.engine.start();
  const local = (minutes: number) =>
    new Date(anchor + minutes * MINUTE).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  expect(f.runs()).toMatchObject([
    { reason: `2 missed runs (window closed), ${local(1)} to ${local(2)}` },
  ]);
});
it("does not lose a skip saved while a tick is waiting for its schedule list", async () => {
  const f = fixture();
  await f.engine.start();
  const listing = deferred<SavedSchedule[]>();
  f.schedules.list.mockReturnValueOnce(listing.promise);
  await vi.advanceTimersToNextTimerAsync();
  const skipping = f.engine.skipNext(f.saved.id, slotAt(2));
  listing.resolve(f.items);
  expect(await skipping).toEqual({ ok: true, slot: new Date(anchor + 2 * MINUTE).toISOString() });
  expect((await f.state.get()).skips[f.saved.id].slot).toBe(
    new Date(anchor + 2 * MINUTE).toISOString(),
  );
  await vi.advanceTimersToNextTimerAsync();
  expect(f.runner.send).toHaveBeenCalledOnce();
  expect(f.runs()).toHaveLength(2);
});
it("accounts for an expired skip before saving the following slot", async () => {
  const f = fixture();
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(1));
  vi.setSystemTime(anchor + MINUTE + 1);
  expect((await f.engine.status(f.saved.id)).skippedRun).toBeUndefined();
  expect(await f.engine.skipNext(f.saved.id, slotAt(2))).toEqual({
    ok: true,
    slot: new Date(anchor + 2 * MINUTE).toISOString(),
  });
  expect(f.runs().map((run) => run.trigger)).toEqual(["manual", "manual"]);
  expect(f.runner.send).not.toHaveBeenCalled();
});
it("cleans a stale skip on the next save even when another schedule is skipped", async () => {
  const f = fixture();
  f.items.push({ ...f.saved, id: "second" });
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(1));
  f.saved.updatedAt = new Date(anchor + 1000).toISOString();
  expect((await f.engine.status(f.saved.id)).skippedRun).toBeUndefined();
  await f.engine.skipNext("second", slotAt(1));
  expect(Object.keys((await f.state.get()).skips)).toEqual(["second"]);
});

it("does not fire late after sleep when Skip is clicked before the timer wakes", async () => {
  const f = fixture();
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(1));
  vi.setSystemTime(anchor + 5 * MINUTE);
  expect(await f.engine.skipNext(f.saved.id, slotAt(6))).toEqual({
    ok: true,
    slot: new Date(anchor + 6 * MINUTE).toISOString(),
  });
  expect(f.runner.send).not.toHaveBeenCalled();
  expect(f.runs()[1]).toMatchObject({
    reason: expect.stringContaining("4 missed runs (computer asleep)"),
  });
});
it("keeps a future skip when the saved tick is ahead after a clock correction", async () => {
  const f = fixture(new Date(anchor + 3 * MINUTE).toISOString());
  await f.engine.start();
  const slot = new Date(anchor + MINUTE).toISOString();
  expect(await f.engine.skipNext(f.saved.id, slotAt(1))).toEqual({ ok: true, slot });
  expect((await f.engine.status(f.saved.id)).skippedRun).toBe(slot);
  expect((await f.state.get()).skips[f.saved.id].slot).toBe(slot);
});
it("preserves an unreadable schedule skip when saving another skip", async () => {
  const f = fixture();
  await f.engine.start();
  await f.engine.skipNext(f.saved.id, slotAt(1));
  f.saved.trigger = { kind: "interval", every: 1, unit: "hours" };
  f.schedules.get.mockRejectedValue(new Error("unreadable"));
  await vi.advanceTimersByTimeAsync(1000);
  const second = { ...f.saved, id: "second" };
  f.items.push(second);
  f.schedules.get.mockImplementation(async (id) => {
    if (id === f.saved.id) throw new Error("unreadable");
    return second;
  });
  await f.engine.skipNext(second.id, slotAt(60));
  expect(Object.keys((await f.state.get()).skips)).toEqual([f.saved.id, second.id]);
});
