// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { S } from "../src/strings.js";
import { UsagePerformanceTable } from "../ui/src/usage/usage-performance-table";
import type { PerformanceRow } from "../ui/src/usage/usage-performance";

afterEach(cleanup);
const rows: PerformanceRow[] = [
  { id: "b", name: "Beta", runs: 2, averageDurationMs: 190_000, failureRate: 1 / 3, totalTokens: 2000 },
  { id: "a", name: "Alpha", runs: 1, averageDurationMs: 42_000, failureRate: 0, totalTokens: 1000 },
  { id: "c", name: "Gamma", runs: 3, averageDurationMs: 3_900_000, failureRate: 1, totalTokens: 3000 },
];
const order = () => within(screen.getByRole("table", { name: S.usage.performance })).getAllByRole("rowheader").map((cell) => cell.textContent);

it("defaults to tokens descending with formatted metrics and a labelled table", () => {
  render(createElement(UsagePerformanceTable, { rows }));
  expect(order()).toEqual(["Gamma", "Beta", "Alpha"]);
  expect(screen.getByRole("columnheader", { name: S.usage.totalTokens }).getAttribute("aria-sort")).toBe("descending");
  const beta = screen.getByRole("rowheader", { name: "Beta" }).closest("tr")!;
  expect(within(beta).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["2", "3m 10s", "33%", "2,000"]);
  expect(screen.getByRole("table").getAttribute("aria-labelledby")).toBe(screen.getByRole("heading").id);
});

it.each([S.usage.agent, S.usage.runs, S.usage.averageDuration, S.usage.failureRate, S.usage.totalTokens])("sorts %s both ways with buttons and aria-sort only on the active header", async (label) => {
  const user = userEvent.setup();
  render(createElement(UsagePerformanceTable, { rows }));
  const button = screen.getByRole("button", { name: label });
  button.focus(); await user.keyboard("{Enter}");
  expect(order()).toEqual(["Alpha", "Beta", "Gamma"]);
  expect(button.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  expect(screen.getAllByRole("columnheader").filter((header) => header.hasAttribute("aria-sort"))).toHaveLength(1);
  await user.click(button);
  expect(order()).toEqual(["Gamma", "Beta", "Alpha"]);
  expect(button.closest("th")?.getAttribute("aria-sort")).toBe("descending");
});

it("shows No data for missing duration and keeps it last when sorting duration in either direction", async () => {
  const user = userEvent.setup();
  render(createElement(UsagePerformanceTable, { rows: [...rows, { id: "none", name: "Aardvark", runs: 1, failureRate: 1, totalTokens: 0 }] }));
  expect(screen.getByText(S.usage.noData)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.usage.averageDuration }));
  expect(order()).toEqual(["Alpha", "Beta", "Gamma", "Aardvark"]);
  await user.click(screen.getByRole("button", { name: S.usage.averageDuration }));
  expect(order()).toEqual(["Gamma", "Beta", "Alpha", "Aardvark"]);
});

it.each([{ rows: [] }, { rows: [{ ...rows[0], runs: 0 }] }])("shows an empty state if no agent has finished runs: %j", ({ rows }) => {
  render(createElement(UsagePerformanceTable, { rows }));
  expect(screen.getByText("No finished runs in this period.")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});
