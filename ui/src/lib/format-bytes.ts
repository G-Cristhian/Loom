import { S } from "../../../src/strings";

export function formatBytes(bytes: number): string {
  const units = S.profile.byteUnits;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (Math.round(value) >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  // Choose precision after rounding so the boundary never displays as 10.0.
  return `${value.toFixed(unit > 0 && Math.round(value * 10) / 10 < 10 ? 1 : 0)} ${units[unit]}`;
}
