import { expect, it } from "vitest";
import {
  compareSessions,
  MAX_COMPARE_CELLS,
  MAX_COMPARE_ROWS,
} from "../src/sessions/compare-sessions.js";
import type { Session, SessionMessage } from "../src/sessions/session.js";

const createdAt = "2026-01-01T00:00:00.000Z";
const message = (role: "user" | "agent" | "notice", text: string): SessionMessage => ({
  id: `${role}-${text}`,
  role,
  text,
  createdAt,
});
const session = (messages: SessionMessage[]): Session => ({
  id: "session",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  title: "Question",
  createdAt,
  updatedAt: createdAt,
  messages,
});

it("pairs turns by position even when prompts differ", () => {
  const pairs = compareSessions(
    session([
      message("user", "A"),
      message("agent", "one"),
      message("user", "B"),
      message("agent", "two"),
    ]),
    session([
      message("user", "B"),
      message("agent", "one"),
      message("user", "C"),
      message("agent", "three"),
    ]),
  );
  expect(pairs.map(({ left, right }) => [left?.prompt, right?.prompt])).toEqual([
    ["A", "B"],
    ["B", "C"],
  ]);
  expect(pairs[0].diff).toEqual([{ kind: "same", left: "one", right: "one" }]);
  expect(pairs[1].diff).toEqual([{ kind: "changed", left: "two", right: "three" }]);
});

it("joins all agent messages with blank lines and excludes notices and tools", () => {
  const tool: SessionMessage = {
    id: "tool",
    role: "tool",
    text: "tool output",
    createdAt,
    tool: { name: "read", type: "file", status: "ok", durationMs: 1 },
  };
  const saved = session([
    message("notice", "before"),
    tool,
    message("user", "Prompt"),
    message("agent", "First"),
    tool,
    message("notice", "between"),
    message("agent", "Second"),
    message("notice", "after"),
  ]);
  expect(compareSessions(saved, saved)).toEqual([
    {
      left: { prompt: "Prompt", response: "First\n\nSecond", failed: false },
      right: { prompt: "Prompt", response: "First\n\nSecond", failed: false },
      diff: [
        { kind: "same", left: "First", right: "First" },
        { kind: "same", left: "", right: "" },
        { kind: "same", left: "Second", right: "Second" },
      ],
    },
  ]);
});

it("includes a failed reply and marks the turn even if another agent message follows", () => {
  const failed: SessionMessage = {
    id: "failed",
    role: "agent",
    text: "Partial",
    createdAt,
    failed: true,
  };
  const [pair] = compareSessions(
    session([message("user", "Q"), failed, message("agent", "Continuation")]),
    session([message("user", "Q")]),
  );
  expect(pair.left).toEqual({ prompt: "Q", response: "Partial\n\nContinuation", failed: true });
  expect(pair.right?.failed).toBe(false);
});

it.each(["left", "right"] as const)("keeps unmatched turns on the %s", (side) => {
  const short = session([message("user", "Q")]);
  const long = session([
    message("user", "Q"),
    message("user", "Extra"),
    message("agent", "Extra response"),
  ]);
  const pairs = side === "left" ? compareSessions(long, short) : compareSessions(short, long);
  expect(pairs).toHaveLength(2);
  expect(pairs[1][side]).toEqual({ prompt: "Extra", response: "Extra response", failed: false });
  expect(pairs[1][side === "left" ? "right" : "left"]).toBeUndefined();
  expect(pairs[1].diff).toEqual([
    side === "left"
      ? { kind: "removed", left: "Extra response" }
      : { kind: "added", right: "Extra response" },
  ]);
});

it("keeps unanswered prompts and ignores agent messages before the first user", () => {
  const [first, second] = compareSessions(
    session([message("agent", "Orphan"), message("user", "First"), message("user", "Second")]),
    session([]),
  );
  expect(first.left).toEqual({ prompt: "First", response: "", failed: false });
  expect(second.left).toEqual({ prompt: "Second", response: "", failed: false });
  expect(first.diff).toEqual([]);
  expect(
    compareSessions(
      session([]),
      session([message("notice", "Only notice"), message("agent", "Orphan")]),
    ),
  ).toEqual([]);
});

it("does not mutate either session", () => {
  const a = session([message("user", "Q"), message("agent", "A")]),
    b = session([message("user", "Other")]);
  const before = structuredClone([a, b]);
  compareSessions(a, b)[0].left!.response = "Changed result";
  expect([a, b]).toEqual(before);
});

it("keeps full responses when the diff exceeds its bound", () => {
  const response = Array(5001).fill("line").join("\n");
  const [pair] = compareSessions(
    session([message("user", "Q"), message("agent", response)]),
    session([]),
  );
  expect(pair.left?.response).toBe(response);
  expect(pair.diff).toEqual({ tooLarge: true });
});

function responses(texts: string[]): Session {
  return session(
    texts.flatMap((text, index) => [message("user", `Question ${index}`), message("agent", text)]),
  );
}

it("keeps diffs through the total cell budget and skips every later pair", () => {
  const lines = 2000,
    response = Array(lines).fill("line").join("\n");
  const allowed = MAX_COMPARE_CELLS / (lines * lines);
  expect(Number.isInteger(allowed)).toBe(true);
  expect(allowed * lines).toBeLessThan(MAX_COMPARE_ROWS);
  const texts = [...Array<string>(allowed).fill(response), "extra", ""];
  const pairs = compareSessions(responses(texts), responses(texts));
  for (const pair of pairs.slice(0, allowed)) {
    expect(pair.diff).toHaveLength(lines);
    expect(Array.isArray(pair.diff) && pair.diff.every((row) => row.kind === "same")).toBe(true);
  }
  expect(pairs.slice(allowed).map((pair) => pair.diff)).toEqual([
    { tooLarge: true },
    { tooLarge: true },
  ]);
  expect(pairs[allowed].left?.response).toBe("extra");
  expect(pairs[allowed].right?.response).toBe("extra");
});

it("keeps diffs through the total row budget even with no DP cells, then skips later pairs", () => {
  const lines = 500,
    response = Array(lines).fill("line").join("\r\n");
  const allowed = MAX_COMPARE_ROWS / lines;
  expect(Number.isInteger(allowed)).toBe(true);
  const pairs = compareSessions(
    responses([...Array<string>(allowed).fill(response), "extra", ""]),
    session([]),
  );
  for (const pair of pairs.slice(0, allowed)) {
    expect(pair.diff).toHaveLength(lines);
    expect(Array.isArray(pair.diff) && pair.diff.every((row) => row.kind === "removed")).toBe(true);
  }
  expect(pairs.slice(allowed).map((pair) => pair.diff)).toEqual([
    { tooLarge: true },
    { tooLarge: true },
  ]);
  expect(pairs[allowed].left?.response).toBe("extra");
  expect(pairs[allowed].right).toBeUndefined();
});

it("budgets actual rows when insertions and deletions surround shared lines", () => {
  const lines = 500,
    response = Array(lines).fill("line").join("\n");
  const fullTurns = Math.floor((MAX_COMPARE_ROWS - 2) / lines);
  const remainder = MAX_COMPARE_ROWS - 2 - fullTurns * lines;
  const before = [
    ...Array<string>(fullTurns).fill(response),
    Array(remainder).fill("line").join("\n"),
  ];
  const pairs = compareSessions(
    responses([...before, "A\nB", "tiny"]),
    responses([...before.map(() => ""), "B\nA", "tiny"]),
  );
  expect(
    pairs
      .slice(0, before.length)
      .reduce((sum, pair) => sum + (Array.isArray(pair.diff) ? pair.diff.length : 0), 0),
  ).toBe(MAX_COMPARE_ROWS - 2);
  expect(pairs.slice(before.length).map((pair) => pair.diff)).toEqual([
    { tooLarge: true },
    { tooLarge: true },
  ]);
  expect(pairs[before.length].left?.response).toBe("A\nB");
  expect(pairs[before.length].right?.response).toBe("B\nA");
});
