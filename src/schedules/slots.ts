import { compileCron } from "./cron.js";
import type { SavedSchedule } from "./schedule.js";

export const MINUTE = 60_000;
export const MAX_MISSED_SLOTS = 10_000;
export const minute = (time: number) => Math.floor(time / MINUTE) * MINUTE;
export interface Slots { count: number; capped: boolean; first?: number; last?: number }

/** Slots in (after, through], never before the current saved version of a schedule. */
export function scheduleSlots(schedule: SavedSchedule, after: number, through: number): Slots {
  if (schedule.trigger.kind === "watch") return { count: 0, capped: false };
  const anchor = minute(Date.parse(schedule.updatedAt));
  after = Math.max(after, anchor);
  const end = minute(through);
  if (end <= after) return { count: 0, capped: false };
  if (schedule.trigger.kind === "interval") {
    if (schedule.trigger.unit === "days") {
      const date = new Date(anchor);
      const hour = date.getHours();
      const minutes = date.getMinutes();
      const result: Slots = { count: 0, capped: false };
      while (date.getTime() <= end) {
        date.setDate(date.getDate() + schedule.trigger.every);
        date.setHours(hour, minutes, 0, 0);
        const time = date.getTime();
        if (time <= after) continue;
        if (time > end) break;
        if (result.count === MAX_MISSED_SLOTS) { result.capped = true; break; }
        result.first ??= time;
        result.last = time;
        result.count++;
      }
      return result;
    }
    const step = schedule.trigger.every * { minutes: MINUTE, hours: 60 * MINUTE }[schedule.trigger.unit];
    const first = anchor + (Math.floor((after - anchor) / step) + 1) * step;
    if (first > end) return { count: 0, capped: false };
    const count = Math.floor((end - first) / step) + 1;
    return { count: Math.min(count, MAX_MISSED_SLOTS), capped: count > MAX_MISSED_SLOTS, first, last: first + (count - 1) * step };
  }
  const compiled = compileCron(schedule.trigger.expression);
  const result: Slots = { count: 0, capped: false };
  if (!compiled) return result;
  const start = minute(after) + MINUTE;
  const date = new Date(start);
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  while (day.getTime() <= end) {
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
    // Skip whole nonmatching dates instead of scanning years of irrelevant minutes.
    if (compiled.matchesDate(day)) {
      for (let time = Math.max(start, Math.ceil(day.getTime() / MINUTE) * MINUTE); time <= end && time < next.getTime();) {
        date.setTime(time);
        if (!compiled.matchesHour(date)) {
          time += (60 - date.getMinutes()) * MINUTE;
          continue;
        }
        time += MINUTE;
        if (!compiled.matchesTime(date)) continue;
        if (result.count === MAX_MISSED_SLOTS) { result.capped = true; return result; }
        result.first ??= date.getTime();
        result.last = date.getTime();
        result.count++;
      }
    }
    day.setTime(next.getTime());
  }
  return result;
}
