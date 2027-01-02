import { S } from "../../../src/strings";

export const countFormat = new Intl.NumberFormat("en-US");
const costFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const percentFormat = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 0,
});
export const formatCost = (cost: number | undefined) =>
  cost === undefined
    ? S.usage.noEstimate
    : cost > 0 && cost < 0.01
      ? S.usage.smallEstimate
      : costFormat.format(cost);
export const formatFailureRate = (rate: number) => percentFormat.format(rate);

export function formatDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0)
    return S.usage.noData;
  if (durationMs > 0 && durationMs < 1000)
    return S.sessions.trace.milliseconds(Math.round(durationMs));
  const seconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const unit = S.usage.duration;
  if (hours)
    return [unit.hours(hours), minutes % 60 ? unit.minutes(minutes % 60) : ""]
      .filter(Boolean)
      .join(" ");
  if (minutes)
    return [unit.minutes(minutes), seconds % 60 ? unit.seconds(seconds % 60) : ""]
      .filter(Boolean)
      .join(" ");
  return unit.seconds(seconds);
}
