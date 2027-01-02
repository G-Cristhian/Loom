import { expect, it } from "vitest";
import { compileFilePattern, ignoredFileName } from "../src/schedules/watch-pattern.js";

it.each([
  [undefined, "file.pdf", true],
  ["", "anything", true],
  ["*", "", true],
  ["*.pdf", "report.pdf", true],
  ["*.pdf", "report.pdf.tmp", false],
  ["a*b*c", "abbbc", true],
  ["a*b*c", "ab", false],
  ["file?.pdf", "file1.pdf", true],
  ["file?.pdf", "file12.pdf", false],
  ["?.pdf", "😀.pdf", true],
  ["[abc].pdf", "b.pdf", true],
  ["[abc].pdf", "d.pdf", false],
  ["[a-z][0-9].pdf", "a9.pdf", true],
  ["[a-z][0-9].pdf", "A9.pdf", false],
  ["[!a]", "!", true],
  ["[!a]", "b", false],
  ["[-a]", "-", true],
  ["[z-a]", "-", true],
  ["[]", "[]", true],
  ["[a", "[a", true],
  ["[[]", "[", true],
  ["a.+($)^{}|.pdf", "a.+($)^{}|.pdf", true],
  ["a.+($)^{}|.pdf", "abc.pdf", false],
] as const)("matches %s against %s: %s", (pattern, name, expected) => {
  expect(compileFilePattern(pattern, "linux")(name)).toBe(expected);
});
it.each(["win32", "darwin", "linux"])(
  "uses %s case rules for literals, sets and ranges",
  (platform) => {
    for (const pattern of ["FILE.PDF", "[A-Z]ile.pdf", "[F]ile.pdf"]) {
      expect(compileFilePattern(pattern, platform)("file.pdf")).toBe(platform !== "linux");
    }
  },
);
it("handles many stars without regex backtracking", () => {
  expect(compileFilePattern("*a".repeat(99) + "b", "linux")("a".repeat(1000))).toBe(false);
});
it.each([".hidden", ".", "a.part", "a.CRDOWNLOAD", "a.tmp", "~$draft.pdf"])(
  "ignores %s",
  (name) => {
    expect(ignoredFileName(name)).toBe(true);
  },
);
it("keeps completed names", () => {
  expect(ignoredFileName("report.pdf")).toBe(false);
  expect(ignoredFileName("part.pdf")).toBe(false);
});
