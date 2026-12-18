import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import type { SchedulerStateStore } from "./scheduler-state.js";
import type { createSessionRunner } from "./session-runner.js";
import { withFileTimeout } from "./context-file-reader.js";
import { MAX_REPLY_TEXT, type SessionEvent } from "./sessions/session.js";
import type { SavedSchedule, ScheduleRun } from "./schedules/schedule.js";
import { MINUTE, minute, scheduleSlots, type Slots } from "./schedules/slots.js";
import { S } from "./strings.js";

export const SCHEDULE_TIMEOUT_MS = 15 * MINUTE;
const reasons = S.schedules.reasons;
const localTime = (time: number) => new Date(time).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export function createScheduler(options: {
  schedules: Pick<ScheduleFileStore, "list" | "get" | "writeRun">;
  runner: Pick<ReturnType<typeof createSessionRunner>, "send">;
  agents: Pick<AgentFileStore, "get">; projects: Pick<ProjectFileStore, "get">;
  state: Pick<SchedulerStateStore, "get" | "set">;
  now?: () => number;
  setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout;
  isWindowOpen: () => boolean;
  onSessionEvent?: (event: SessionEvent) => void;
  onRunsChanged?: (id: string) => void;
}) {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const active = new Set<string>();
  const pending = new Set<Promise<void>>();
  const firedMinute = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let evaluating = false;
  let lastTick: number | undefined;
  let lastWake: number | undefined;
  let launch = true;

  async function write(schedule: SavedSchedule, run: ScheduleRun) {
    try {
      if (await options.schedules.writeRun(schedule.id, run, schedule.createdAt)) options.onRunsChanged?.(schedule.id);
    } catch { /* Drop a failed log write so the other slots can still run. */ }
  }
  function base(schedule: SavedSchedule, at: number): Pick<ScheduleRun, "id" | "startedAt" | "prompt"> {
    return { id: randomUUID(), startedAt: new Date(at).toISOString(), prompt: schedule.prompt };
  }
  async function skipped(schedule: SavedSchedule, at: number, reason: string) {
    await write(schedule, { ...base(schedule, at), status: "skipped", reason });
  }
  async function missed(schedule: SavedSchedule, slots: Slots, cause: string, through: number) {
    if (!slots.count) return;
    await skipped(schedule, slots.first!, reasons.missed(slots.count, slots.capped, cause,
      localTime(slots.first!), localTime(slots.capped ? through : slots.last!)));
  }
  async function fire(schedule: SavedSchedule, at: number) {
    if (!running) return;
    if (active.has(schedule.id)) { await skipped(schedule, at, reasons.stillRunning); return; }
    if (active.size >= 2) { await skipped(schedule, at, reasons.limit); return; }
    const run = base(schedule, at);
    let sessionId: string | undefined;
    let sending = true;
    let outcome: Pick<ScheduleRun, "status" | "error" | "reason" | "response"> | undefined;
    let ended = false;
    let resolve!: () => void;
    const completion = new Promise<void>((done) => { resolve = done; });
    pending.add(completion);
    active.add(schedule.id);
    const release = () => { active.delete(schedule.id); pending.delete(completion); resolve(); };
    const finish = async (result: Pick<ScheduleRun, "status" | "error" | "reason" | "response">) => {
      if (ended) return;
      ended = true;
      if (stopped && result.status === "failed") result = { status: "failed", error: reasons.closedDuringRun };
      try { await write(schedule, { ...run, ...result, finishedAt: new Date(now()).toISOString(), ...(sessionId ? { sessionId } : {}) }); }
      finally { release(); }
    };
    try {
      let agent;
      try { agent = await options.agents.get(schedule.agentId); }
      catch { await finish({ status: "failed", error: reasons.agentUnavailable }); return; }
      if (!agent) { await finish({ status: "skipped", reason: reasons.agentDeleted }); return; }
      if (schedule.projectId) {
        let project;
        try {
          project = await withFileTimeout(async (signal) => {
            const project = await options.projects.get(schedule.projectId);
            signal.throwIfAborted();
            if (project?.localPath) {
              if (!isAbsolute(project.localPath) || !(await fs.stat(project.localPath)).isDirectory()) throw new Error();
              signal.throwIfAborted();
              await fs.access(project.localPath, constants.R_OK | constants.X_OK);
            }
            return project;
          });
        } catch (error) {
          await finish({ status: "failed", error: error instanceof Error && error.name === "AbortError" ? reasons.projectUnreachable : reasons.projectUnavailable });
          return;
        }
        if (!project) { await finish({ status: "skipped", reason: reasons.projectDeleted }); return; }
      }
      // Resource checks can yield to a toggle, edit, deletion or shutdown.
      const current = await options.schedules.get(schedule.id);
      if (!running) { await finish({ status: "failed", error: reasons.closedDuringRun }); return; }
      if (!current?.enabled || current.updatedAt !== schedule.updatedAt || current.createdAt !== schedule.createdAt) {
        release(); return;
      }
      if (!options.isWindowOpen()) {
        try { await missed(schedule, { count: 1, capped: false, first: at, last: at }, reasons.windowClosed, at); }
        finally { release(); }
        return;
      }
      if ((firedMinute.get(schedule.id) ?? -Infinity) >= minute(at)) { release(); return; }
      firedMinute.set(schedule.id, minute(at));
      const result = await options.runner.send(null, { agentId: schedule.agentId, projectId: schedule.projectId, text: schedule.prompt }, (event) => {
        try { options.onSessionEvent?.(event); } catch { /* A renderer failure must not lose the run result. */ }
        if (event.type === "done") {
          outcome = { status: "ran", response: event.message.text.slice(0, MAX_REPLY_TEXT) };
        } else if (event.type === "error") {
          outcome = { status: "failed", error: event.code === "busy" ? reasons.failed : reasons[event.code] };
        }
        if (outcome && !sending) void finish(outcome).catch(() => {});
      }, { timeoutMs: SCHEDULE_TIMEOUT_MS, title: S.schedules.sessionTitle(schedule.name, localTime(at)) });
      // Events during setup may carry a temporary ID. Only send's result confirms a saved session.
      sending = false;
      if ("sessionId" in result) sessionId = result.sessionId;
      else outcome = { status: "failed", error: reasons[result.error] };
      if (outcome) await finish(outcome);
      else if (stopped) await finish({ status: "failed", error: reasons.closedDuringRun });
    } catch { await finish({ status: "failed", error: reasons.failed }); }
  }
  async function tick(time: number, asleep: boolean) {
    evaluating = true;
    try {
      if (launch) {
        const saved = await options.state.get();
        lastTick = saved === undefined ? undefined : Date.parse(saved);
        if (lastTick !== undefined && lastTick > time + 5 * MINUTE) lastTick = undefined;
      }
      if (lastTick !== undefined && time > lastTick) {
        const cause = launch || !options.isWindowOpen() ? reasons.windowClosed : asleep ? reasons.asleep : undefined;
        const schedules = await options.schedules.list();
        for (const listed of schedules) {
          if (!running) return;
          if (!listed.enabled) continue;
          try {
            const slots = scheduleSlots(listed, lastTick, time);
            if (!slots.count) continue;
            const schedule = await options.schedules.get(listed.id);
            if (!running) return;
            if (!schedule?.enabled || schedule.updatedAt !== listed.updatedAt || schedule.createdAt !== listed.createdAt) continue;
            if (cause) await missed(schedule, slots, cause, time);
            else {
              if (slots.count > 1) await missed(schedule, scheduleSlots(schedule, lastTick, slots.last! - MINUTE), reasons.delayed, time);
              await fire(schedule, slots.last!);
            }
          } catch { /* One failed read must not block the other schedules. */ }
        }
        const ids = new Set(schedules.map((schedule) => schedule.id));
        for (const id of firedMinute.keys()) if (!ids.has(id)) firedMinute.delete(id);
      }
    } catch { /* A failed evaluation must not repeat these slots on the next tick. */ }
    finally {
      // Do not move backwards if the system clock changes, even during shutdown.
      lastTick = Math.max(lastTick ?? time, time);
      launch = false;
      try { await options.state.set(new Date(lastTick).toISOString()); }
      catch { /* Keep evaluating in memory and try saving again next tick. */ }
      evaluating = false;
    }
  }
  function runTick(): Promise<void> {
    const time = now();
    const asleep = lastWake !== undefined && time - lastWake > 2.5 * MINUTE;
    lastWake = time;
    if (!running || evaluating) return Promise.resolve();
    const work = tick(time, asleep);
    pending.add(work);
    void work.finally(() => pending.delete(work));
    return work;
  }
  function arm() {
    if (!running) return;
    timer = setTimer(() => { arm(); void runTick(); }, MINUTE - (now() % MINUTE) + 250);
  }
  return {
    async start() {
      if (running || stopped) return;
      running = true;
      arm();
      await runTick();
    },
    stop() {
      running = false;
      stopped = true;
      if (timer !== undefined) clearTimer(timer);
      return Promise.allSettled([...pending]).then(() => {});
    },
  };
}
