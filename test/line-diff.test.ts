import { expect, it } from "vitest";
import { lineDiff, type LineDiffRow } from "../src/sessions/line-diff.js";

const same = (line: string): LineDiffRow => ({ kind: "same", left: line, right: line });

it("returns shared lines unchanged", () => {
  expect(lineDiff("one\ntwo", "one\ntwo")).toEqual([same("one"), same("two")]);
});

it("pairs a replacement into a changed row", () => {
  expect(lineDiff("first\nold\nlast", "first\nnew\nlast")).toEqual([
    same("first"),
    { kind: "changed", left: "old", right: "new" },
    same("last"),
  ]);
});

it.each([0, 1, 2])("aligns an insertion at position %i", (position) => {
  const before = ["one", "two"],
    after = [...before];
  after.splice(position, 0, "inserted");
  const expected: LineDiffRow[] = before.map(same);
  expected.splice(position, 0, { kind: "added", right: "inserted" });
  expect(lineDiff(before.join("\n"), after.join("\n"))).toEqual(expected);
});

it.each([0, 1, 2])("aligns a deletion at position %i", (position) => {
  const after = ["one", "two"],
    before = [...after];
  before.splice(position, 0, "deleted");
  const expected: LineDiffRow[] = after.map(same);
  expected.splice(position, 0, { kind: "removed", left: "deleted" });
  expect(lineDiff(before.join("\n"), after.join("\n"))).toEqual(expected);
});

it("normalizes CRLF without folding spaces, bare carriage returns or trailing newlines", () => {
  expect(lineDiff("one\r\ntwo\r\n", "one\ntwo\n")).toEqual([same("one"), same("two"), same("")]);
  expect(lineDiff(" a ", "a")).toEqual([{ kind: "changed", left: " a ", right: "a" }]);
  expect(lineDiff("a\rb", "a\nb")).toEqual([
    { kind: "changed", left: "a\rb", right: "a" },
    { kind: "added", right: "b" },
  ]);
  expect(lineDiff("a", "a\n")).toEqual([same("a"), { kind: "added", right: "" }]);
});

it("handles empty sides without inventing an empty line", () => {
  expect(lineDiff("", "")).toEqual([]);
  expect(lineDiff("", "a\nb")).toEqual([
    { kind: "added", right: "a" },
    { kind: "added", right: "b" },
  ]);
  expect(lineDiff("a\nb", "")).toEqual([
    { kind: "removed", left: "a" },
    { kind: "removed", left: "b" },
  ]);
  expect(lineDiff("", "\n")).toEqual([
    { kind: "added", right: "" },
    { kind: "added", right: "" },
  ]);
});

it("pairs multiple replacements only inside the same hunk", () => {
  expect(lineDiff("old1\nold2\nold3\nshared\nend", "new1\nnew2\nshared\nend\nextra")).toEqual([
    { kind: "changed", left: "old1", right: "new1" },
    { kind: "changed", left: "old2", right: "new2" },
    { kind: "removed", left: "old3" },
    same("shared"),
    same("end"),
    { kind: "added", right: "extra" },
  ]);
});

it("finds the LCS with repeated lines and preserves each side in order", () => {
  const left = "a\nb\na\nc",
    right = "b\na\nb\nc";
  const rows = lineDiff(left, right) as LineDiffRow[];
  expect(rows.filter((row) => row.kind === "same")).toHaveLength(3);
  expect(rows.flatMap((row) => (row.left === undefined ? [] : [row.left])).join("\n")).toBe(left);
  expect(rows.flatMap((row) => (row.right === undefined ? [] : [row.right])).join("\n")).toBe(
    right,
  );
});

it.each([
  [5001, 1],
  [1, 5001],
  [5001, 0],
  [0, 5001],
  [2000, 2001],
  [2001, 2000],
])("quickly skips LCS for %i by %i lines", (left, right) => {
  const a = Array(left).fill("a").join("\n"),
    b = Array(right).fill("b").join("\n");
  const started = performance.now();
  expect(lineDiff(a, b)).toEqual({ tooLarge: true });
  expect(performance.now() - started).toBeLessThan(500);
});

it("accepts exactly 5000 lines and exactly four million cells", () => {
  expect(lineDiff(Array(5000).fill("a").join("\n"), "a")).toHaveLength(5000);
  const text = Array(2000).fill("a").join("\n");
  expect(lineDiff(text, text)).toEqual(Array(2000).fill(same("a")));
});
