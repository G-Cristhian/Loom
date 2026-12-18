import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import type { SchedulerStateStore } from "./scheduler-state.js";
import type { createSessionRunner } from "./session-runner.js";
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
  const handledThrough = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let evaluating = false;
  let lastTick: number | undefined;
  let launch = true;

  async function write(schedule: SavedSchedule, run: ScheduleRun) {
    if (await options.schedules.writeRun(schedule.id, run, schedule.createdAt)) {
      try { options.onRunsChanged?.(schedule.id); } catch { /* The window may have closed. */ }
    }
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
    let ended = false;
    let resolve!: () => void;
    const completion = new Promise<void>((done) => { resolve = done; });
    pending.add(completion);
    active.add(schedule.id);
    const release = () => { active.delete(schedule.id); pending.delete(completion); resolve(); };
    const finish = async (result: Pick<ScheduleRun, "status" | "error" | "reason" | "response">, sessionId?: string) => {
      if (ended) return;
      ended = true;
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
          project = await options.projects.get(schedule.projectId);
          if (project?.localPath) {
            if (!isAbsolute(project.localPath) || !(await fs.stat(project.localPath)).isDirectory()) throw new Error();
            await fs.access(project.localPath, constants.R_OK | constants.X_OK);
          }
        } catch { await finish({ status: "failed", error: reasons.projectUnavailable }); return; }
        if (!project) { await finish({ status: "skipped", reason: reasons.projectDeleted }); return; }
      }
      // Resource checks can yield to a toggle, edit, deletion or shutdown.
      const current = await options.schedules.get(schedule.id);
      if (!running || !current?.enabled || current.updatedAt !== schedule.updatedAt || current.createdAt !== schedule.createdAt) {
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
          void finish({ status: "ran", response: event.message.text.slice(0, MAX_REPLY_TEXT) }, event.sessionId).catch(() => {});
        } else if (event.type === "error") {
          void finish({ status: "failed", error: event.code === "busy" ? reasons.failed : reasons[event.code] }, event.sessionId).catch(() => {});
        }
      }, { timeoutMs: SCHEDULE_TIMEOUT_MS, title: S.schedules.sessionTitle(schedule.name, localTime(at)).slice(0, 60) });
      if ("error" in result) await finish({ status: "failed", error: reasons[result.error] });
    } catch { await finish({ status: "failed", error: reasons.failed }); }
  }
  async function tick() {
    if (!running || evaluating) return;
    evaluating = true;
    const time = now();
    try {
      if (launch && lastTick === undefined) {
        const saved = await options.state.get();
        if (!running) return;
        lastTick = saved === undefined ? undefined : Date.parse(saved);
      }
      if (lastTick !== undefined && time > lastTick) {
        const cause = launch || !options.isWindowOpen() ? reasons.windowClosed : time - lastTick > 2 * MINUTE ? reasons.asleep : undefined;
        const schedules = await options.schedules.list();
        let failed = false;
        for (const listed of schedules) {
          if (!running) return;
          if (!listed.enabled) continue;
          try {
            const schedule = await options.schedules.get(listed.id);
            if (!running) return;
            if (!schedule?.enabled) continue;
            const after = Math.max(lastTick, handledThrough.get(schedule.id) ?? lastTick);
            const slots = scheduleSlots(schedule, after, time);
            if (slots.count) {
              if (cause) await missed(schedule, slots, cause, time);
              else {
                if (slots.count > 1) await missed(schedule, scheduleSlots(schedule, after, slots.last! - MINUTE), reasons.delayed, time);
                await fire(schedule, slots.last!);
              }
            }
            handledThrough.set(schedule.id, time);
          } catch { failed = true; /* One failed read or write must not block the other schedules. */ }
        }
        // Keep successful work in memory while retrying an incomplete tick.
        if (failed) return;
        const ids = new Set(schedules.map((schedule) => schedule.id));
        for (const id of firedMinute.keys()) if (!ids.has(id)) firedMinute.delete(id);
      }
      if (!running) return;
      // Do not move backwards if the system clock changes.
      const completed = Math.max(lastTick ?? time, time);
      await options.state.set(new Date(completed).toISOString());
      lastTick = completed;
      handledThrough.clear();
      launch = false;
    } catch { /* Keep the previous completed tick and try again at the next minute. */ }
    finally { evaluating = false; }
  }
  function runTick(): Promise<void> {
    if (!running || evaluating) return Promise.resolve();
    const work = tick();
    pending.add(work);
    void work.finally(() => pending.delete(work));
    return work;
  }
  function arm() {
    if (!running) return;
    timer = setTimer(() => { arm(); void runTick(); }, MINUTE - (now() % MINUTE));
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
