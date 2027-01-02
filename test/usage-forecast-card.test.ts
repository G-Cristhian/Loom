// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { forecastUsage } from "../ui/src/usage/usage-forecast";
import { UsageForecastCard } from "../ui/src/usage/usage-forecast-card";
import { usageDay as day, usageNow as now, usageSession as session } from "./usage-fixtures.js";

afterEach(cleanup);
const iso = (time: number) => new Date(time).toISOString();
const usage = { tokensIn: 10, tokensOut: 5, model: "fixture", estimatedCost: 10 };

it.each([
  [7.01, 7],
  [9.43, 9],
])(
  "labels %s days of usage with %i whole days while retaining exact forecast math",
  (days, wholeDays) => {
    const forecast = forecastUsage(
      [session({ createdAt: iso(now - days * day), usage })],
      now,
      [],
    )!;
    render(createElement(UsageForecastCard, { forecast }));
    expect(screen.getByText(`Based on the last ${wholeDays} days`)).toBeTruthy();
    expect(forecast.windowDays).toBeCloseTo(days);
    expect(forecast.total).toBeCloseTo((10 / days) * 30);
  },
);

it.each([
  [1, "Based on the last 1 day"],
  [7, "Based on the last 7 days"],
] as const)("uses singular or plural window text for %i", (days, expected) => {
  expect(S.usage.forecastWindow(days)).toBe(expected);
});

it.each([1, 2])("shows %i missing-usage sessions alongside the unpriced note", (count) => {
  const forecast = forecastUsage(
    [
      session({ id: "priced", createdAt: iso(now - 10 * day), usage }),
      session({ id: "unpriced", usage: { tokensIn: 1, tokensOut: 2, model: "unknown" } }),
      ...Array.from({ length: count }, (_, index) =>
        session({ id: `old-${index}`, createdAt: iso(now - 180 * day) }),
      ),
    ],
    now,
    [],
  );
  render(createElement(UsageForecastCard, { forecast }));
  expect(screen.getByText("Based on the last 10 days")).toBeTruthy();
  expect(screen.getByText(S.usage.missingUsage(count))).toBeTruthy();
  expect(screen.getByText(S.usage.missingPrice(1))).toBeTruthy();
});

it("shows the empty state for an upgrading user with only two days of recorded usage", () => {
  const forecast = forecastUsage(
    [
      session({ id: "old", createdAt: iso(now - 180 * day) }),
      session({ id: "recent", createdAt: iso(now - 2 * day), usage }),
    ],
    now,
    [],
  );
  render(createElement(UsageForecastCard, { forecast }));
  expect(screen.getByText(S.usage.forecastEmpty)).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});
