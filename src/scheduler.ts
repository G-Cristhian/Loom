import { heldAgentName } from "./guardrails/held-store.js";
import type { HeldStore, HeldItem, DeliveryKind } from "./guardrails/held-store.js";
import { randomUUID } from "node:crypto";
import type { AgentFileStore } from "./agent-files.js";
import type { ProjectFileStore } from "./project-files.js";
import type { ScheduleFileStore } from "./schedule-files.js";
import type { SchedulerState, SchedulerStateStore } from "./scheduler-state.js";
import type { createSessionRunner } from "./session-runner.js";
import { checkRunResources } from "./run-resources.js";
import { RUN_TIMEOUT_MS } from "./turn-timeouts.js";
import { MAX_MESSAGE_TEXT, MAX_REPLY_TEXT, type SessionEvent } from "./sessions/session.js";
import type {
  RunNowResult,
  SavedSchedule,
  ScheduleRun,
  ScheduleStatus,
  SkipNextResult,
} from "./schedules/schedule.js";
import { MAX_MISSED_SLOTS, MINUTE, minute, scheduleSlots, type Slots } from "./schedules/slots.js";
import {
  notificationBody,
  type ScheduleNotification,
  type ScheduleReply,
} from "./schedule-output.js";
import { S, scheduleDateTime } from "./strings.js";
import {
  compareReadyFiles,
  createFolderWatcher,
  type FolderWatchFs,
  type ReadyFile,
} from "./folder-watcher.js";
import { sendScheduleWebhook } from "./schedule-webhook.js";
import { runReasons } from "./agents/import-review.js";

export const SCHEDULE_TIMEOUT_MS = RUN_TIMEOUT_MS;
const reasons = runReasons;

export function createScheduler(options: {
  schedules: Pick<ScheduleFileStore, "list" | "get" | "writeRun" | "webhookTarget">;
  runner: Pick<ReturnType<typeof createSessionRunner>, "send">;
  agents: Pick<AgentFileStore, "get">;
  projects: Pick<ProjectFileStore, "get">;
  state: Pick<SchedulerStateStore, "get" | "set">;
  held?: Pick<HeldStore, "add">;
  appendOutput?: (schedule: SavedSchedule, reply: ScheduleReply) => Promise<void>;
  notify?: (notification: ScheduleNotification) => void;
  fetch?: typeof fetch;
  now?: () => number;
  watchFs?: FolderWatchFs;
  platform?: string;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  isWindowOpen: () => boolean;
  onSessionEvent?: (event: SessionEvent) => void;
  onRunsChanged?: (id: string) => void;
  onStatusChanged?: (id: string) => void;
}) {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? setTimeout;
  const clearTimer = options.clearTimer ?? clearTimeout;
  const webhookStop = new AbortController();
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
  let skips: SchedulerState["skips"] = {};
  let loaded: Promise<void> | undefined;
  let stateQueue = Promise.resolve();
  let watches: NonNullable<SchedulerState["watches"]> = {};
  const watchDefinitions = new Map<string, SavedSchedule>();
  type WatchEntry = {
    watcher: ReturnType<typeof createFolderWatcher>;
    schedule: SavedSchedule;
    queue: ReadyFile[];
    error?: string;
  };
  const watchers = new Map<string, WatchEntry>();

  function drainWatches() {
    if (!running) return;
    for (const [id, entry] of watchers) {
      if (active.size >= 2) break;
      if (active.has(id) || !entry.queue.length) continue;
      const file = entry.queue.shift()!;
      void track(fire(entry.schedule, now(), false, file.path));
    }
  }
  async function syncWatch(id: string, schedule: SavedSchedule | undefined) {
    const previous = watchDefinitions.get(id);
    const trigger = schedule?.trigger;
    const reset =
      previous &&
      (previous.createdAt !== schedule?.createdAt ||
        JSON.stringify(previous.trigger) !== JSON.stringify(trigger));
    const existing = watchers.get(id);
    if (existing && (reset || !schedule?.enabled || trigger?.kind !== "watch")) {
      existing.watcher.stop();
      watchers.delete(id);
      changed(id);
      if (schedule && existing.queue.length)
        await skipped(existing.schedule, now(), S.schedules.watch.discarded(existing.queue.length));
    }
    if (reset || trigger?.kind !== "watch") delete watches[id];
    if (!schedule || trigger?.kind !== "watch") {
      watchDefinitions.delete(id);
      return;
    }
    watchDefinitions.set(id, schedule);
    if (!schedule.enabled || !running) return;
    const current = watchers.get(id);
    if (current) {
      current.schedule = schedule;
      return;
    }
    const entry: WatchEntry = {
      schedule,
      queue: [],
      watcher: createFolderWatcher({
        ...trigger,
        seen: watches[id]?.seen,
        fs: options.watchFs,
        platform: options.platform,
        now,
        setTimer,
        clearTimer,
        onError(error) {
          if (watchers.get(id) !== entry || entry.error === error) return;
          entry.error = error;
          changed(id);
        },
        onScan(seen, files) {
          return serialized(async () => {
            if (!running || watchers.get(id) !== entry) return;
            const previous = watches[id];
            watches[id] = { seen };
            try {
              await saveState(new Map([[id, entry.schedule]]));
            } catch (error) {
              if (previous) watches[id] = previous;
              else delete watches[id];
              throw error;
            }
            if (!running || watchers.get(id) !== entry) return;
            const available = Math.max(0, 20 - entry.queue.length);
            entry.queue.push(...files.slice(0, available));
            entry.queue.sort(compareReadyFiles);
            if (files.length > available)
              await skipped(
                entry.schedule,
                now(),
                S.schedules.watch.overflow(files.length - available),
              );
            drainWatches();
          });
        },
      }),
    };
    watchers.set(id, entry);
    void track(entry.watcher.start());
  }
  async function syncWatches(schedules: ReadonlyMap<string, SavedSchedule | undefined>) {
    for (const [id, schedule] of schedules) await syncWatch(id, schedule);
    for (const id of new Set([...watchDefinitions.keys(), ...Object.keys(watches)])) {
      if (schedules.has(id)) continue;
      try {
        await syncWatch(id, await options.schedules.get(id));
      } catch {}
    }
    drainWatches();
  }

  function changed(id: string) {
    try {
      options.onStatusChanged?.(id);
    } catch {}
  }
  function track<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(
      () => {},
      () => {},
    );
    pending.add(settled);
    void settled.then(() => pending.delete(settled));
    return work;
  }
  function serialized<T>(action: () => Promise<T>): Promise<T> {
    const work = stateQueue.then(action);
    stateQueue = work.then(
      () => {},
      () => {},
    );
    return track(work);
  }
  function loadState() {
    return (loaded ??= options.state.get().then((saved) => {
      skips = saved.skips;
      watches = saved.watches ?? {};
      lastTick = saved.lastTick === undefined ? undefined : Date.parse(saved.lastTick);
      if (lastTick !== undefined && lastTick > now() + 5 * MINUTE) lastTick = undefined;
    }));
  }
  async function clearStaleSkips(
    schedules: ReadonlyMap<string, SavedSchedule | undefined>,
    time: number,
  ) {
    for (const [id, skip] of Object.entries(skips)) {
      if (Date.parse(skip.slot) <= time) {
        clearSkip(id);
        continue;
      }
      try {
        const schedule = schedules.has(id) ? schedules.get(id) : await options.schedules.get(id);
        if (!schedule || !matchingSkip(schedule)) clearSkip(id);
      } catch {}
    }
  }
  async function saveState(
    schedules: ReadonlyMap<string, SavedSchedule | undefined>,
    time = Math.min(lastTick ?? -Infinity, now()),
  ) {
    await clearStaleSkips(schedules, time);
    return options.state.set({
      ...(lastTick === undefined ? {} : { lastTick: new Date(lastTick).toISOString() }),
      skips,
      ...(Object.keys(watches).length ? { watches } : {}),
    });
  }
  function clearSkip(id: string) {
    if (!Object.hasOwn(skips, id)) return;
    delete skips[id];
    changed(id);
  }
  function matchingSkip(schedule: SavedSchedule) {
    const skip = Object.hasOwn(skips, schedule.id) ? skips[schedule.id] : undefined;
    return schedule.trigger.kind !== "watch" &&
      schedule.enabled &&
      skip?.updatedAt === schedule.updatedAt
      ? skip
      : undefined;
  }
  function nextSlot(schedule: SavedSchedule, time: number) {
    return schedule.enabled
      ? scheduleSlots(schedule, time, time + 366 * 24 * 60 * MINUTE).first
      : undefined;
  }
  function slotsWithoutSkip(schedule: SavedSchedule, after: number, through: number): Slots {
    const skip = matchingSkip(schedule);
    const slot = skip ? Date.parse(skip.slot) : undefined;
    if (slot === undefined || slot <= after || slot > through)
      return scheduleSlots(schedule, after, through);
    const before = scheduleSlots(schedule, after, slot - MINUTE);
    const beyond = scheduleSlots(schedule, slot, through);
    return {
      count: Math.min(MAX_MISSED_SLOTS, before.count + beyond.count),
      capped: before.capped || beyond.capped || before.count + beyond.count > MAX_MISSED_SLOTS,
      first: before.first ?? beyond.first,
      last: beyond.last ?? before.last,
    };
  }

  async function write(schedule: SavedSchedule, run: ScheduleRun, rethrow = false) {
    let written;
    try {
      written = await options.schedules.writeRun(schedule.id, run, schedule.createdAt);
    } catch (error) {
      if (rethrow) throw error;
      return false;
    }
    if (written) {
      try {
        options.onRunsChanged?.(schedule.id);
      } catch {}
    }
    return written;
  }
  function base(
    schedule: SavedSchedule,
    at: number,
    manual = false,
    file?: string,
  ): Pick<ScheduleRun, "id" | "startedAt" | "prompt" | "trigger" | "file"> {
    return {
      id: randomUUID(),
      startedAt: new Date(at).toISOString(),
      prompt: schedule.prompt,
      ...(file === undefined ? {} : { file }),
      ...(manual ? { trigger: "manual" } : {}),
    };
  }
  async function skipped(schedule: SavedSchedule, at: number, reason: string, manual = false) {
    await write(schedule, { ...base(schedule, at, manual), status: "skipped", reason });
  }
  async function missed(schedule: SavedSchedule, slots: Slots, cause: string, through: number) {
    if (!slots.count) return;
    await skipped(
      schedule,
      slots.first!,
      reasons.missed(
        slots.count,
        slots.capped,
        cause,
        scheduleDateTime(slots.first!),
        scheduleDateTime(slots.capped ? through : slots.last!),
      ),
    );
  }
  async function deliver(
    item: HeldItem,
    kind: DeliveryKind,
    approval = false,
  ): Promise<string | undefined> {
    const schedule = item.schedule;
    if (!schedule) return undefined;
    const reply = { finishedAt: item.createdAt, response: item.response };
    if (kind === "file") {
      try {
        if (stopped || !options.appendOutput) throw new Error();
        if (approval) {
          const project = schedule.projectId
            ? await options.projects.get(schedule.projectId)
            : undefined;
          if (!item.projectPath || project?.localPath !== item.projectPath) throw new Error();
        }
        await options.appendOutput(schedule, reply);
      } catch {
        return S.schedules.output.writeError(schedule.output?.file ?? "");
      }
    } else if (kind === "webhook") {
      try {
        if (approval) {
          const current = await options.schedules.get(schedule.id);
          if (
            !current ||
            current.createdAt !== schedule.createdAt ||
            JSON.stringify(current.output?.webhook) !== JSON.stringify(schedule.output?.webhook)
          )
            return S.schedules.webhook.missing;
        }
        return await sendScheduleWebhook(schedule, reply, {
          agents: options.agents,
          schedules: options.schedules,
          fetch: options.fetch,
          signal: webhookStop.signal,
          setTimer,
          clearTimer,
        });
      } catch {
        return S.schedules.webhook.network;
      }
    } else {
      try {
        options.notify?.({
          scheduleId: schedule.id,
          title: schedule.name,
          body: notificationBody({ status: "ran", response: item.response }),
        });
      } catch {
        return S.guardrails.deliveryUnknown;
      }
    }
    return undefined;
  }
  async function fire(schedule: SavedSchedule, at: number, manual = false, file?: string) {
    if (!running) return;
    if (active.has(schedule.id)) {
      await skipped(schedule, at, reasons.stillRunning);
      return;
    }
    if (active.size >= 2) {
      await skipped(schedule, at, reasons.limit, manual);
      return;
    }
    const run = base(schedule, at, manual, file);
    let outputError: string | undefined;
    function prepareRun() {
      run.prompt = schedule.prompt;
      outputError = schedule.output?.file
        ? S.schedules.output.writeError(schedule.output.file)
        : undefined;
      if (file === undefined) return true;
      const parts = schedule.prompt.split("{{file}}");
      const length =
        parts.reduce((sum, part) => sum + part.length, 0) + (parts.length - 1) * file.length;
      if (length > MAX_MESSAGE_TEXT) return false;
      run.prompt = parts.join(file);
      return true;
    }
    let sessionId: string | undefined;
    let guardrail: ScheduleRun["guardrail"];
    let sending = true;
    let outcome:
      Pick<ScheduleRun, "status" | "error" | "reason" | "response" | "outputError"> | undefined;
    let ended = false;
    let resolve!: () => void;
    const completion = new Promise<void>((done) => {
      resolve = done;
    });
    pending.add(completion);
    active.add(schedule.id);
    changed(schedule.id);
    const release = () => {
      active.delete(schedule.id);
      pending.delete(completion);
      resolve();
      changed(schedule.id);
      drainWatches();
    };
    const finish = async (
      result: Pick<ScheduleRun, "status" | "error" | "reason" | "response" | "outputError">,
    ) => {
      if (ended) return;
      ended = true;
      if (stopped && result.status === "failed")
        result = { status: "failed", error: reasons.closedDuringRun };
      try {
        const finishedAt = new Date(now()).toISOString();
        const heldItem: HeldItem = {
          id: run.id,
          agentId: schedule.agentId,
          agentName: "",
          source: schedule.name,
          createdAt: finishedAt,
          response: result.response ?? "",
          rules: guardrail?.rules ?? [],
          schedule: { ...schedule, prompt: run.prompt },
          deliveries: {},
          ...(sessionId ? { sessionId } : {}),
        };
        let webhookError: string | undefined;
        if (result.status === "ran" && guardrail?.held) {
          try {
            if (!options.held) throw new Error();
            const project = schedule.projectId
              ? await options.projects.get(schedule.projectId)
              : undefined;
            await options.held.add({
              ...heldItem,
              agentName: await heldAgentName(options.agents, schedule.agentId),
              ...(project?.localPath ? { projectPath: project.localPath } : {}),
            });
            result = { ...result, status: "held" };
          } catch {
            result = { status: "failed", error: S.guardrails.holdError };
          }
        } else {
          if (result.status === "ran" && schedule.output?.file) {
            const error = await deliver(heldItem, "file");
            if (error) result = { ...result, outputError: error };
          }
          if (!stopped && schedule.output?.notify && result.status !== "skipped") {
            if (result.status === "ran") await deliver(heldItem, "notification");
            else
              try {
                options.notify?.({
                  scheduleId: schedule.id,
                  title: schedule.name,
                  body: notificationBody(result),
                });
              } catch {}
          }
          if (result.status === "ran" && schedule.output?.webhook)
            webhookError = await deliver(heldItem, "webhook");
        }
        await write(schedule, {
          ...run,
          ...result,
          finishedAt,
          ...(sessionId ? { sessionId } : {}),
          ...(webhookError ? { webhookError } : {}),
          ...(guardrail ? { guardrail } : {}),
        });
      } finally {
        release();
      }
    };
    try {
      while (true) {
        if (!prepareRun()) {
          await finish({ status: "failed", error: S.schedules.watch.promptTooLong });
          return;
        }
        const resourceFailure = await checkRunResources(schedule, options.agents, options.projects);
        const current = await options.schedules.get(schedule.id);
        if (!running) {
          await finish({ status: "failed", error: reasons.closedDuringRun });
          return;
        }
        if (!current || current.createdAt !== schedule.createdAt) {
          release();
          return;
        }
        if (!manual && (!current.enabled || current.updatedAt !== schedule.updatedAt)) {
          if (
            file !== undefined &&
            current.enabled &&
            current.trigger.kind === "watch" &&
            schedule.trigger.kind === "watch" &&
            current.trigger.folder === schedule.trigger.folder &&
            current.trigger.pattern === schedule.trigger.pattern
          ) {
            schedule = current;
            continue;
          }
          if (file !== undefined) await syncWatch(schedule.id, current);
          release();
          return;
        }
        if (resourceFailure) {
          await finish(
            resourceFailure === "agentDeleted" || resourceFailure === "projectDeleted"
              ? { status: "skipped", reason: reasons[resourceFailure] }
              : {
                  status: "failed",
                  error: reasons[resourceFailure],
                  ...(outputError &&
                  (resourceFailure === "projectUnavailable" ||
                    resourceFailure === "projectUnreachable")
                    ? { outputError }
                    : {}),
                },
          );
          return;
        }
        break;
      }
      if (!manual && file === undefined && !options.isWindowOpen()) {
        try {
          await missed(
            schedule,
            { count: 1, capped: false, first: at, last: at },
            reasons.windowClosed,
            at,
          );
        } finally {
          release();
        }
        return;
      }
      if (!manual && file === undefined) {
        if ((firedMinute.get(schedule.id) ?? -Infinity) >= minute(at)) {
          release();
          return;
        }
        firedMinute.set(schedule.id, minute(at));
      }
      const result = await options.runner.send(
        null,
        { agentId: schedule.agentId, projectId: schedule.projectId, text: run.prompt },
        (event) => {
          try {
            options.onSessionEvent?.(event);
          } catch {}
          if (event.type === "done") {
            if (event.message.role === "agent") guardrail = event.message.guardrail;
            outcome = { status: "ran", response: event.message.text.slice(0, MAX_REPLY_TEXT) };
          } else if (event.type === "error") {
            outcome = {
              status: "failed",
              error: event.code === "busy" ? reasons.failed : reasons[event.code],
            };
          }
          if (outcome && !sending) void finish(outcome).catch(() => {});
        },
        {
          timeoutMs: SCHEDULE_TIMEOUT_MS,
          title: (manual ? S.schedules.manualSessionTitle : S.schedules.sessionTitle)(
            schedule.name,
            scheduleDateTime(at),
          ),
        },
      );
      sending = false;
      if ("sessionId" in result) sessionId = result.sessionId;
      else outcome = { status: "failed", error: reasons[result.error] };
      if (outcome) await finish(outcome);
      else if (stopped) await finish({ status: "failed", error: reasons.closedDuringRun });
    } catch {
      await finish({ status: "failed", error: reasons.failed });
    }
  }
  async function tick(time: number, asleep: boolean) {
    const current = new Map<string, SavedSchedule | undefined>();
    try {
      await loadState();
      const schedules = await options.schedules.list();
      for (const schedule of schedules) current.set(schedule.id, schedule);
      if (!running) return;
      await syncWatches(current);
      if ((lastTick !== undefined && time > lastTick) || Object.keys(skips).length) {
        const cause =
          launch || !options.isWindowOpen()
            ? reasons.windowClosed
            : asleep
              ? reasons.asleep
              : undefined;
        for (const listed of schedules) {
          if (!running) return;
          if (!listed.enabled || lastTick === undefined || time <= lastTick) continue;
          try {
            const slots = scheduleSlots(listed, lastTick, time);
            if (!slots.count) continue;
            const schedule = await options.schedules.get(listed.id);
            current.set(listed.id, schedule);
            if (!running) return;
            if (
              !schedule?.enabled ||
              schedule.updatedAt !== listed.updatedAt ||
              schedule.createdAt !== listed.createdAt
            ) {
              continue;
            }
            if (cause)
              await missed(schedule, slotsWithoutSkip(schedule, lastTick, time), cause, time);
            else {
              if (slots.count > 1)
                await missed(
                  schedule,
                  slotsWithoutSkip(schedule, lastTick, slots.last! - MINUTE),
                  reasons.delayed,
                  time,
                );
              if (matchingSkip(schedule)?.slot !== new Date(slots.last!).toISOString())
                await fire(schedule, slots.last!);
            }
          } catch {}
        }
        for (const id of firedMinute.keys()) if (!current.has(id)) firedMinute.delete(id);
      }
    } catch {
    } finally {
      lastTick = Math.max(lastTick ?? time, time);
      launch = false;
      try {
        await saveState(current, time);
      } catch {}
      evaluating = false;
    }
  }
  function runTick({ inQueue = false } = {}): Promise<void> {
    const time = now();
    const asleep = lastWake !== undefined && time - lastWake > 2.5 * MINUTE;
    lastWake = time;
    if (!running || (!inQueue && evaluating)) return Promise.resolve();
    evaluating = true;
    return inQueue ? tick(time, asleep) : serialized(() => tick(time, asleep));
  }
  function arm() {
    if (!running) return;
    timer = setTimer(
      () => {
        arm();
        void runTick();
      },
      MINUTE - (now() % MINUTE) + 250,
    );
  }
  return {
    deliverHeld: (item: HeldItem, kind: DeliveryKind) => deliver(item, kind, true),
    async scheduleChanged(id: string) {
      if (!running) return;
      await serialized(async () => {
        await loadState();
        const schedule = await options.schedules.get(id);
        await syncWatch(id, schedule);
        await saveState(new Map([[id, schedule]]));
      });
    },
    async idle() {
      await stateQueue;
      await Promise.all([...watchers.values()].map((entry) => entry.watcher.idle()));
      await stateQueue;
    },
    async runNow(id: string): Promise<RunNowResult> {
      if (!running) return { ok: false, reason: "notRunning" };
      const schedule = await options.schedules.get(id);
      if (!running) return { ok: false, reason: "notRunning" };
      if (!schedule) return { ok: false, reason: "notFound" };
      if (schedule.trigger.kind === "watch") return { ok: false, reason: "watch" };
      if (active.has(id)) return { ok: false, reason: "alreadyRunning" };
      void track(fire(schedule, now(), true));
      return { ok: true };
    },
    skipNext(id: string, expectedSlot: string): Promise<SkipNextResult> {
      if (!running) return Promise.resolve({ ok: false, reason: "notRunning" });
      return serialized(async () => {
        if (!running) return { ok: false, reason: "notRunning" };
        await loadState();
        if (!running) return { ok: false, reason: "notRunning" };
        const schedule = await options.schedules.get(id);
        if (!running) return { ok: false, reason: "notRunning" };
        if (!schedule) return { ok: false, reason: "notFound" };
        if (!schedule.enabled) return { ok: false, reason: "disabled" };
        const time = now();
        const next = nextSlot(schedule, time);
        if (next === undefined) return { ok: false, reason: "noUpcomingSlot" };
        const slot = new Date(next).toISOString();
        if (slot !== expectedSlot) return { ok: false, reason: "slotChanged" };
        const skip = matchingSkip(schedule);
        if (skip && Date.parse(skip.slot) > time) return { ok: false, reason: "alreadySkipped" };
        if (Object.values(skips).some((skip) => Date.parse(skip.slot) <= time))
          await runTick({ inQueue: true });
        if (!running) return { ok: false, reason: "notRunning" };
        const current = new Map([[id, schedule]]);
        const previous = Object.hasOwn(skips, id) ? skips[id] : undefined;
        skips[id] = { slot, updatedAt: schedule.updatedAt };
        try {
          await saveState(current);
          const written = await write(
            schedule,
            { ...base(schedule, next, true), status: "skipped", reason: reasons.manualSkip },
            true,
          );
          if (!written) {
            clearSkip(id);
            await saveState(current);
            return { ok: false, reason: "notFound" };
          }
        } catch (error) {
          if (previous) skips[id] = previous;
          else delete skips[id];
          await saveState(current);
          throw error;
        }
        changed(id);
        return { ok: true, slot };
      });
    },
    async status(id: string): Promise<ScheduleStatus> {
      await loadState();
      const schedule = await options.schedules.get(id);
      const time = now();
      const next = schedule ? nextSlot(schedule, time) : undefined;
      const skip = schedule ? matchingSkip(schedule) : undefined;
      const watchError = watchers.get(id)?.error;
      return {
        running: active.has(id),
        ...(watchError ? { watchError } : {}),
        ...(next === undefined ? {} : { nextRun: new Date(next).toISOString() }),
        ...(skip && Date.parse(skip.slot) > time ? { skippedRun: skip.slot } : {}),
      };
    },
    async start() {
      if (running || stopped) return;
      running = true;
      arm();
      await runTick();
      await Promise.all([...watchers.values()].map((entry) => entry.watcher.idle()));
    },
    stop() {
      running = false;
      stopped = true;
      for (const entry of watchers.values()) {
        entry.watcher.stop();
        if (entry.queue.length)
          void track(
            skipped(entry.schedule, now(), S.schedules.watch.quitDiscarded(entry.queue.length)),
          );
      }
      watchers.clear();
      webhookStop.abort();
      if (timer !== undefined) clearTimer(timer);
      return Promise.allSettled([...pending]).then(() => {});
    },
  };
}
