import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { knowledgeChunks } from "../src/agents/knowledge-chunks.js";
const split = (text: string, file = "made-up.txt") => [...knowledgeChunks(text, file)];

it("uses 500-character windows with exactly 50 characters of overlap", () => {
  const text = Array.from({ length: 1300 }, (_, i) => String.fromCharCode(65 + (i % 26))).join("");
  const chunks = split(text);
  expect(chunks.map((chunk) => chunk.text.length)).toEqual([500, 500, 400]);
  expect(chunks.map((chunk) => chunk.index)).toEqual([0, 1, 2]);
  expect(chunks[0].text.slice(-50)).toBe(chunks[1].text.slice(0, 50));
  expect(chunks[1].text.slice(-50)).toBe(chunks[2].text.slice(0, 50));
  expect(
    chunks[0].text +
      chunks
        .slice(1)
        .map((chunk) => chunk.text.slice(50))
        .join(""),
  ).toBe(text);
});

it.each([
  ["a".repeat(415) + "\n\n" + "b".repeat(40) + ". " + "c".repeat(100), 417],
  ["a".repeat(425) + ". " + "b".repeat(40) + " " + "c".repeat(100), 426],
  ["a".repeat(440) + " " + "b".repeat(100), 441],
  ["a".repeat(399) + " " + "b".repeat(200), 500],
])("prefers paragraphs, then sentences, then whitespace near the window end %#", (text, length) => {
  expect(split(text as string)[0].text).toHaveLength(length as number);
});

it.each(["", " ", "\n\t".repeat(600)])("never emits whitespace-only chunks %#", (text) =>
  expect(split(text)).toEqual([]),
);
it("keeps short text in one chunk and produces content hashes independent of file and position", () => {
  const text = "A fictional comet stops for tea.";
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 32);
  expect(split(text)).toEqual([{ id: hash, file: "made-up.txt", index: 0, text }]);
  expect(split(text, "other.md")[0].id).toBe(hash);
  expect(split(text + "!")[0].id).not.toBe(hash);
});
it.each([
  "a".repeat(499) + "😀" + "b".repeat(700),
  "a".repeat(449) + "😀" + "b".repeat(700),
  "😀".repeat(900),
])("never splits a surrogate pair at either edge %#", (text) => {
  const chunks = split(text);
  for (const chunk of chunks) {
    expect(chunk.text.length).toBeLessThanOrEqual(500);
    expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(chunk.text)).toBe(false);
  }
  expect(chunks.length).toBeGreaterThan(1);
});
