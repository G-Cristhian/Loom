import { expect, it } from "vitest";
import {
  parseSessionCompareRoute,
  parseSessionContinueRoute,
  parseSessionRoute,
  sessionComparePath,
  sessionContinuePath,
  sessionPath,
} from "../ui/src/lib/hash-router";

it("builds and parses continue routes without confusing compare or detail routes", () => {
  expect(sessionContinuePath("original-id")).toBe("#/sessions/original-id/continue");
  expect(parseSessionContinueRoute(sessionContinuePath("original-id"))).toEqual({
    id: "original-id",
  });
  expect(parseSessionRoute(sessionContinuePath("original-id"))).toBeNull();
  expect(parseSessionCompareRoute(sessionContinuePath("original-id"))).toBeNull();
  expect(parseSessionContinueRoute(sessionComparePath("a", "b"))).toBeNull();
  expect(parseSessionCompareRoute(sessionComparePath("a", "b"))).toEqual({
    leftId: "a",
    rightId: "b",
  });
  expect(parseSessionRoute(sessionComparePath("a", "b"))).toBeNull();
  for (const id of ["original-id", "new", "continue", "compare"]) {
    expect(parseSessionRoute(sessionPath(id))).toEqual({ id, editing: false });
    expect(parseSessionContinueRoute(sessionPath(id))).toBeNull();
  }
  expect(parseSessionRoute("#/sessions")).toEqual({ id: "", editing: false });
});

it.each([
  "#/sessions/a/continue/",
  "#/sessions/a/continue/extra",
  "#/sessions//continue",
  "#/agents/a/continue",
  "#/sessions/a/continue/edit",
])("rejects an incomplete or unrelated continue path: %s", (path) => {
  expect(parseSessionContinueRoute(path)).toBeNull();
  expect(parseSessionRoute(path)).toBeNull();
});
