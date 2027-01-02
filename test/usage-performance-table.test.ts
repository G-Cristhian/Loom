// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { UsagePerformanceTable } from "../ui/src/usage/usage-performance-table";
import type { PerformanceColumn } from "../ui/src/usage/usage-performance";
import { performanceRows as rows, performanceSortCases } from "./usage-fixtures.js";

afterEach(cleanup);
const labels: Record<PerformanceColumn, string> = {
  name: S.usage.agent,
  runs: S.usage.runs,
  averageDurationMs: S.usage.averageDuration,
  failureRate: S.usage.failureRate,
  totalTokens: S.usage.totalTokens,
};
const order = () =>
  within(screen.getByRole("table", { name: S.usage.performance }))
    .getAllByRole("rowheader")
    .map((cell) => cell.textContent);

it("defaults to tokens descending with formatted metrics and a labelled table", () => {
  render(createElement(UsagePerformanceTable, { href: () => undefined, rows }));
  expect(order()).toEqual(["Delta", "Gamma", "Beta", "Alpha"]);
  expect(
    screen.getByRole("columnheader", { name: S.usage.totalTokens }).getAttribute("aria-sort"),
  ).toBe("descending");
  const beta = screen.getByRole("rowheader", { name: "Beta" }).closest("tr")!;
  expect(
    within(beta)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["2", "3m 10s", "33%", "2,000"]);
  expect(screen.getByRole("table").getAttribute("aria-labelledby")).toBe(
    screen.getByRole("heading").id,
  );
});

it.each(performanceSortCases)(
  "sorts %s both ways with buttons and aria-sort only on the active header",
  async (column, ascending, descending) => {
    const user = userEvent.setup();
    render(createElement(UsagePerformanceTable, { href: () => undefined, rows }));
    const button = screen.getByRole("button", { name: labels[column] });
    button.focus();
    await user.keyboard("{Enter}");
    expect(order()).toEqual(ascending);
    expect(button.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(
      screen.getAllByRole("columnheader").filter((header) => header.hasAttribute("aria-sort")),
    ).toHaveLength(1);
    await user.click(button);
    expect(order()).toEqual(descending);
    expect(button.closest("th")?.getAttribute("aria-sort")).toBe("descending");
  },
);

it("shows No data for missing duration and keeps it last when sorting duration in either direction", async () => {
  const user = userEvent.setup();
  render(
    createElement(UsagePerformanceTable, {
      href: () => undefined,
      rows: [...rows, { id: "none", name: "Aardvark", runs: 1, failureRate: 1, totalTokens: 0 }],
    }),
  );
  expect(screen.getByText(S.usage.noData)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.usage.averageDuration }));
  expect(order()).toEqual(["Delta", "Alpha", "Beta", "Gamma", "Aardvark"]);
  await user.click(screen.getByRole("button", { name: S.usage.averageDuration }));
  expect(order()).toEqual(["Gamma", "Beta", "Alpha", "Delta", "Aardvark"]);
});

it.each([{ rows: [] }, { rows: [{ ...rows[0], runs: 0 }] }])(
  "shows an empty state if no agent has finished runs: %j",
  ({ rows }) => {
    render(createElement(UsagePerformanceTable, { href: () => undefined, rows }));
    expect(screen.getByText("No finished runs in this period.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  },
);

it.each(["averageDurationMs", "failureRate"] as const)(
  "keeps token-only rows visible and last via the %s header in both directions",
  async (column) => {
    const user = userEvent.setup();
    render(
      createElement(UsagePerformanceTable, {
        href: () => undefined,
        rows: [
          ...rows,
          { id: "tokens", name: "Aardvark", runs: 0, failureRate: 0, totalTokens: 5000 },
        ],
      }),
    );
    const tokenRow = screen.getByRole("rowheader", { name: "Aardvark" }).closest("tr")!;
    expect(
      within(tokenRow)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["0", S.usage.noData, S.usage.noData, "5,000"]);
    const [, ascending, descending] = performanceSortCases.find(([key]) => key === column)!;
    const button = screen.getByRole("button", { name: labels[column] });
    await user.click(button);
    expect(order()).toEqual([...ascending, "Aardvark"]);
    await user.click(button);
    expect(order()).toEqual([...descending, "Aardvark"]);
  },
);
