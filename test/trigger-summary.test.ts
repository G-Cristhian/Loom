import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import cronstrue from "cronstrue";
import { triggerSummary } from "../src/schedules/trigger-summary.js";
import { cronPreview } from "../ui/src/schedules/cron-preview.js";

afterEach(() => vi.restoreAllMocks());
it.each([
  [1, "minutes", "Every minute"],
  [5, "minutes", "Every 5 minutes"],
  [1, "hours", "Every hour"],
  [2, "hours", "Every 2 hours"],
  [1, "days", "Every day"],
  [3, "days", "Every 3 days"],
] as const)("summarizes interval %i %s", (every, unit, expected) => {
  expect(triggerSummary({ kind: "interval", every, unit }, cronPreview)).toBe(expected);
});
it("summarizes cron with the English preview and truncates to 30 characters including the ellipsis", () => {
  const trigger = { kind: "cron", expression: "0 9 * * MON-FRI" } as const;
  const preview = cronPreview(trigger.expression)!;
  expect(preview).toBe("At 09:00 AM, Monday through Friday");
  expect(triggerSummary(trigger, cronPreview)).toBe(preview.slice(0, 29) + "…");
  expect(triggerSummary(trigger, () => "x".repeat(30))).toHaveLength(30);
  expect(triggerSummary(trigger, () => "x".repeat(31))).toBe("x".repeat(29) + "…");
  expect(triggerSummary(trigger, () => "Every minute")).toBe("Every minute");
});
it("never calls cronstrue for invalid cron and catches preview failures", () => {
  const describe = vi.spyOn(cronstrue, "toString");
  expect(cronPreview("@yearly")).toBeNull();
  expect(describe).not.toHaveBeenCalled();
  describe.mockImplementation(() => {
    throw new Error("Cannot describe");
  });
  expect(cronPreview("* * * * *")).toBeNull();
  expect(describe).toHaveBeenCalledExactlyOnceWith("* * * * *", {
    locale: "en",
    throwExceptionOnParseError: true,
  });
});
it("uses the invalid cron fallback when the preview is unavailable", () => {
  expect(triggerSummary({ kind: "cron", expression: "@daily" }, cronPreview)).toBe(
    S.schedules.cronInvalid.slice(0, 29) + "…",
  );
});
it("normalizes tabs and repeated spaces before describing cron", () => {
  const describe = vi.spyOn(cronstrue, "toString");
  expect(cronPreview(" 0\t9  * * *\t")).toBe("At 09:00 AM");
  expect(describe).toHaveBeenCalledExactlyOnceWith("0 9 * * *", {
    locale: "en",
    throwExceptionOnParseError: true,
  });
});
