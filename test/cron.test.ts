import { expect, it } from "vitest";
import { compileCron, MAX_CRON_LENGTH, validCron } from "../src/schedules/cron.js";

function matchesCron(expression: unknown, date: Date): boolean {
  const compiled = compileCron(expression);
  return !!compiled && compiled.matchesDate(date) && compiled.matchesTime(date);
}

it.each([
  "* * * * *",
  "0 0 1 1 0",
  "59 23 31 12 7",
  "*/5 */2 */3 */2 */1",
  "1-59/5 0-23/2 1-31/2 1-12/2 0-7/2",
  "0,15,30,45 8,12,18 1,15 1,6,12 0,6,7",
  "0 9 * JAN MON",
  "0 9 * jan,Dec sun-sat",
  "0 0 1 JAN-DEC/2 MON-FRI/2",
  "0-10,20-30/2,*/15 * * * *",
  "  0\t9 * * *  ",
  "01 09 01 01 01",
  "*/100 0 1 1 0",
  "0-0 0 1 1 SUN",
  "0 9 * 1,MAR,12 0,wed,7",
])("accepts standard five-field cron: %s", (expression) =>
  expect(validCron(expression)).toBe(true),
);

it.each([
  undefined,
  null,
  1,
  {},
  [],
  "",
  " ",
  "* * * *",
  "0 * * * * *",
  "0 * * * * * 2026",
  "@yearly",
  "@daily",
  "@reboot",
  "0 0 ? * *",
  "0 0 L * *",
  "0 0 1W * *",
  "0 0 * * MON#2",
  "60 * * * *",
  "-1 * * * *",
  "* 24 * * *",
  "* * 0 * *",
  "* * 32 * *",
  "* * * 0 *",
  "* * * 13 *",
  "* * * * 8",
  "* * * JANUARY *",
  "* * * * MONDAY",
  "MON * * * *",
  "* JAN * * *",
  "* * MON * *",
  "* * * SUN *",
  "* * * * JAN",
  ",1 * * * *",
  "1, * * * *",
  "1,,2 * * * *",
  "*/0 * * * *",
  "*/-1 * * * *",
  "*/1.5 * * * *",
  "*/ * * * *",
  "1-5/0 * * * *",
  "1-5/ * * * *",
  "1-5//2 * * * *",
  "1/2 * * * *",
  "1- * * * *",
  "-2 * * * *",
  "2-1 * * * *",
  "0-60 * * * *",
  "1-2-3 * * * *",
  "* * * DEC-JAN *",
  "* * * * FRI-MON",
  "+1 * * * *",
  "1.5 * * * *",
  "1e1 * * * *",
  "* * * * *\n",
  "*\n* * * *",
  "* * * * *\u0000",
  "*/99999999999999999999 * * * *",
  "1".repeat(MAX_CRON_LENGTH) + " * * * *",
])("rejects unsupported or malformed cron: %j", (expression) =>
  expect(validCron(expression)).toBe(false),
);

it("accepts all month and weekday names case insensitively", () => {
  for (const month of "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")) {
    for (const day of "SUN MON TUE WED THU FRI SAT".split(" "))
      expect(validCron(`0 0 * ${month.toLowerCase()} ${day}`)).toBe(true);
  }
});

it.each([
  ["* * * * *", true],
  ["15 9 16 12 3", true],
  ["15 9 * DEC WED", true],
  ["10-20/5 8-10 1-31 1-12 MON-FRI", true],
  ["0,15,30 7,9 1,16 JAN,DEC SUN,WED", true],
  ["*/5 */3 */3 */1 *", true],
  ["*/10 * * * *", false],
  ["* 10 * * *", false],
  ["* * 17 * *", false],
  ["* * * JAN *", false],
  ["* * * * MON", false],
  ["0 0 * * *", false],
  ["* * * *", false],
  ["* * * * 8", false],
  ["@daily", false],
  ["* * 16 * MON", true],
  ["* * 17 * WED", true],
  ["* * 17 * MON", false],
])("matches local fields and the day OR rule: %s", (expression, expected) => {
  expect(matchesCron(expression, new Date(2026, 11, 16, 9, 15))).toBe(expected);
});
it.each(["0", "7", "SUN", "6-7", "MON-SUN", "0,7"])("handles Sunday %s", (dow) => {
  expect(matchesCron(`0 9 * * ${dow}`, new Date(2026, 11, 20, 9))).toBe(dow !== "MON-SUN");
});
it("does not match invalid dates or expressions", () => {
  expect(matchesCron("* * * * *", new Date(NaN))).toBe(false);
  for (const value of [undefined, null, {}, "*/0 * * * *", "61 24 * * *"])
    expect(matchesCron(value, new Date())).toBe(false);
});
