export const MAX_CRON_LENGTH = 256;
const months = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const weekdays = "SUN MON TUE WED THU FRI SAT".split(" ");
const fields = [
  { min: 0, max: 59 }, { min: 0, max: 23 }, { min: 1, max: 31 },
  { min: 1, max: 12, names: months }, { min: 0, max: 7, names: weekdays },
];

export function normalizeCron(expression: string): string {
  return expression.trim().replace(/[ \t]+/g, " ");
}

/** Standard five-field cron only. This validates syntax; it never schedules work. */
export function validCron(expression: unknown): expression is string {
  if (typeof expression !== "string" || expression.length > MAX_CRON_LENGTH
    || /[^a-zA-Z0-9*,/\- \t]/.test(expression)) return false;
  const parts = normalizeCron(expression).split(" ");
  if (parts.length !== fields.length) return false;
  return parts.every((part, index) => {
    const { min, max, names } = fields[index];
    const number = (token: string): number => {
      if (/^[0-9]+$/.test(token)) {
        const value = Number(token);
        return Number.isSafeInteger(value) && value >= min && value <= max ? value : NaN;
      }
      const named = names?.indexOf(token.toUpperCase()) ?? -1;
      return named < 0 ? NaN : named + min;
    };
    return part.split(",").every((entry) => {
      const pieces = entry.split("/");
      if (pieces.length > 2) return false;
      const [base, step] = pieces;
      if (step !== undefined && (!/^[0-9]+$/.test(step) || !Number.isSafeInteger(Number(step)) || Number(step) < 1)) return false;
      if (base === "*") return true;
      const range = base.split("-");
      if (range.length === 1) return step === undefined && Number.isFinite(number(base));
      if (range.length !== 2) return false;
      const start = number(range[0]);
      const end = number(range[1]);
      return Number.isFinite(start) && Number.isFinite(end) && start <= end;
    });
  });
}
