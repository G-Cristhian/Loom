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

/** Compile once when counting a gap. Date getters deliberately use local wall time. */
export function compileCron(expression: unknown): { matchesDate: (date: Date) => boolean; matchesTime: (date: Date) => boolean } | undefined {
  if (!validCron(expression)) return undefined;
  const parts = normalizeCron(expression).split(" ");
  const allowed = parts.map((part, index) => {
    const { min, max, names } = fields[index];
    const number = (token: string) => /^[0-9]+$/.test(token) ? Number(token) : names!.indexOf(token.toUpperCase()) + min;
    const values = new Set<number>();
    for (const entry of part.split(",")) {
      const [base, step] = entry.split("/");
      const range = base === "*" ? [min, max] : base.split("-").map(number);
      for (let value = range[0]; value <= (range[1] ?? range[0]); value += Number(step ?? 1)) {
        values.add(index === 4 && value === 7 ? 0 : value);
      }
    }
    return values;
  });
  // A wildcard (including a stepped wildcard) keeps the day fields conjunctive.
  const bothDays = parts[2].startsWith("*") || parts[4].startsWith("*");
  const longestMonth = Math.max(...[...allowed[3]].map((month) => [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]));
  if (bothDays && ![...allowed[2]].some((day) => day <= longestMonth)) return undefined;
  return {
    matchesDate: (date) => {
      const dom = allowed[2].has(date.getDate());
      const dow = allowed[4].has(date.getDay());
      return allowed[3].has(date.getMonth() + 1) && (bothDays ? dom && dow : dom || dow);
    },
    matchesTime: (date) => allowed[0].has(date.getMinutes()) && allowed[1].has(date.getHours()),
  };
}

export function cronMatcher(expression: unknown): (date: Date) => boolean {
  const compiled = compileCron(expression);
  return (date) => !!compiled && compiled.matchesDate(date) && compiled.matchesTime(date);
}

export function matchesCron(expression: unknown, date: Date): boolean {
  return cronMatcher(expression)(date);
}
