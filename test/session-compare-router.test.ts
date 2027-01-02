import { expect, it } from "vitest";
import {
  parseSessionCompareRoute,
  parseSessionRoute,
  sessionComparePath,
  sessionPath,
} from "../ui/src/lib/hash-router";

it("builds and parses the compare route", () => {
  expect(sessionComparePath("left-id", "right-id")).toBe("#/sessions/left-id/compare/right-id");
  expect(parseSessionCompareRoute(sessionComparePath("left-id", "right-id"))).toEqual({
    leftId: "left-id",
    rightId: "right-id",
  });
});

it("preserves normal session, list and new routes", () => {
  for (const id of ["normal-id", "new", "compare"]) {
    expect(parseSessionRoute(sessionPath(id))).toEqual({ id, editing: false });
    expect(parseSessionCompareRoute(sessionPath(id))).toBeNull();
  }
  expect(parseSessionRoute("#/sessions")).toEqual({ id: "", editing: false });
});

it("does not swallow compare routes as a session id", () => {
  expect(parseSessionRoute(sessionComparePath("a", "b"))).toBeNull();
  expect(parseSessionRoute("#/sessions/a/compare/")).toBeNull();
});

it.each([
  "#/sessions/a/compare",
  "#/sessions//compare/b",
  "#/sessions/a/compare/",
  "#/sessions/a/compare/b/extra",
  "#/agents/a/compare/b",
])("rejects an incomplete or unrelated compare path: %s", (path) =>
  expect(parseSessionCompareRoute(path)).toBeNull(),
);
