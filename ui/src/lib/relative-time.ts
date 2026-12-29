import { S } from "../../../src/strings";

const text = S.home;
export const DAY_MS = 86_400_000;
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { style: "narrow" });
const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayYearFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** Whole local calendar days from today; rounding absorbs daylight-saving changes. */
export function daysFromToday(date: Date): number {
  const today = new Date();
  return Math.round((new Date(date).setHours(0, 0, 0, 0) - today.setHours(0, 0, 0, 0)) / DAY_MS);
}
export function dayLabel(value: string): string {
  const date = new Date(value);
  const days = daysFromToday(date);
  if (days === 0) return text.today;
  if (days === -1) return text.yesterday;
  if (days === 1) return text.tomorrow;
  return (date.getFullYear() === new Date().getFullYear() ? dayFormat : dayYearFormat).format(date);
}
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export function dateTimeLabel(value: string): string {
  return text.dayAndTime(dayLabel(value), timeFormat.format(new Date(value)));
}
/** Recent times read as "2h ago"; older ones as a day. */
export function ago(value: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(value)) / 60_000);
  if (minutes < 1) return text.justNow;
  if (minutes < 60) return relativeFormat.format(-minutes, "minute");
  if (minutes < 24 * 60) return relativeFormat.format(-Math.floor(minutes / 60), "hour");
  return daysFromToday(new Date(value)) === -1 ? text.sinceYesterday : dayLabel(value);
}
