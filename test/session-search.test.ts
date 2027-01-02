import { expect, it, vi } from "vitest";
import { MAX_REPLY_TEXT, type Session, type SessionMessage } from "../src/sessions/session.js";
import {
  foldSessionSearchText,
  matchSessionSearch,
  sessionSearchDocument,
} from "../src/sessions/session-search.js";

const createdAt = "2026-01-01T00:00:00.000Z";
const message = (role: Exclude<SessionMessage["role"], "tool">, text: string): SessionMessage => ({
  id: role,
  role,
  text,
  createdAt,
});
const session: Session = {
  id: "example",
  title: "My title",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  createdAt,
  updatedAt: createdAt,
  messages: [
    message("notice", "Ignore this notice"),
    message("user", "My prompt"),
    message("agent", "The answer"),
  ],
};

it.each([
  ["TITLE", "title"],
  ["PROMPT", "prompt"],
  ["ANSWER", "answer"],
])("matches title, user and agent text case insensitively: %s", (query, match) => {
  expect(matchSessionSearch(sessionSearchDocument(session), foldSessionSearchText(query))).toEqual({
    id: session.id,
    title: session.title,
    agentName: "Ada",
    updatedAt: createdAt,
    snippet: expect.objectContaining({ match }),
  });
});
it.each(["notice", "unmatched", "Ada", "prompt answer", "title prompt"])(
  "does not match notices, metadata or separate fields: %s",
  (query) => {
    expect(
      matchSessionSearch(sessionSearchDocument(session), foldSessionSearchText(query)),
    ).toBeUndefined();
  },
);
function sessionSearchSnippet(text: string, query: string) {
  const document = sessionSearchDocument({ ...session, title: text, messages: [] });
  return matchSessionSearch(document, foldSessionSearchText(query.trim()))?.snippet;
}
it("matches failed replies and prefers the title, then messages in saved order", () => {
  const saved: Session = {
    ...session,
    title: "Needle title",
    messages: [
      message("notice", "Needle notice"),
      message("user", "Needle prompt"),
      { id: "reply", role: "agent", text: "Needle failed reply", failed: true, createdAt },
    ],
  };
  expect(matchSessionSearch(sessionSearchDocument(saved), "needle")?.snippet.after).toBe(" title");
  saved.title = "Different";
  expect(matchSessionSearch(sessionSearchDocument(saved), "needle")?.snippet.after).toBe(" prompt");
  saved.messages[1].text = "Different";
  expect(matchSessionSearch(sessionSearchDocument(saved), "needle")?.snippet.after).toBe(
    " failed reply",
  );
});
it("collapses whitespace on both sides while retaining original case and flattening newlines", () => {
  expect(sessionSearchSnippet("Before\nHELLO\t \r\nWorld\nafter", "  hello \n\t world  ")).toEqual({
    before: "Before ",
    match: "HELLO World",
    after: " after",
    cutBefore: false,
    cutAfter: false,
  });
  expect(sessionSearchSnippet("hello unrelated world", "hello world")).toBeUndefined();
});
it("treats query punctuation as literal text", () => {
  expect(sessionSearchSnippet("Use [a.*]+? here", "[a.*]+?")?.match).toBe("[a.*]+?");
  expect(sessionSearchSnippet("Use a here", "[a.*]+?")).toBeUndefined();
});
it.each([
  ["Needle" + " word".repeat(30), false, true],
  ["word ".repeat(30) + "Needle" + " word".repeat(30), true, true],
  ["word ".repeat(30) + "Needle", true, false],
  ["A Needle here", false, false],
])(
  "snips the start, middle and end with cut flags only for omitted text: %#",
  (text, cutBefore, cutAfter) => {
    const snippet = sessionSearchSnippet(text, "needle")!;
    expect(snippet).toMatchObject({ match: "Needle", cutBefore, cutAfter });
    expect(snippet.before.length).toBeLessThanOrEqual(60);
    expect(snippet.after.length).toBeLessThanOrEqual(60);
    expect(text).toContain(snippet.before + snippet.match + snippet.after);
    if (cutBefore) expect(snippet.before.startsWith("word ")).toBe(true);
    if (cutAfter) expect(snippet.after.endsWith(" word")).toBe(true);
  },
);
it.each([
  ["İ before TARGET after", "target", "İ before ", "TARGET", " after"],
  ["Before İSTANBUL after", "i\u0307stanbul", "Before ", "İSTANBUL", " after"],
  ["Before İSTANBUL after", "İSTANBUL", "Before ", "İSTANBUL", " after"],
  ["Before İx after", "i\u0307", "Before ", "İ", "x after"],
  ["Straße ẞ after", "ß", "Stra", "ß", "e ẞ after"],
  ["Before ẞ after", "ß", "Before ", "ẞ", " after"],
  ["İ😀 before 🚀TARGET after", "🚀target", "İ😀 before ", "🚀TARGET", " after"],
  ["ΟΣ end", "ος", "", "ΟΣ", " end"],
  ["ΟΣΑ", "ΟΣ", "", "ΟΣ", "Α"],
])("maps Unicode matches back to original text: %#", (text, query, before, match, after) => {
  expect(sessionSearchSnippet(text, query)).toEqual({
    before,
    match,
    after,
    cutBefore: false,
    cutAfter: false,
  });
});
it("keeps surrogate pairs intact at context boundaries", () => {
  const text = "😀".repeat(40) + "xNeedle" + "x" + "x😀".repeat(40);
  const right = text.indexOf("Needle") + "Needle".length + 60;
  expect(text.charCodeAt(right)).toBeGreaterThanOrEqual(0xdc00);
  expect(text.charCodeAt(right)).toBeLessThanOrEqual(0xdfff);
  const snippet = sessionSearchSnippet(text, "needle")!;
  expect(snippet.before + snippet.match + snippet.after).not.toMatch(/[\uD800-\uDFFF]/u);
  expect(snippet).toMatchObject({ match: "Needle", cutBefore: true, cutAfter: true });
});
it("keeps useful context when the closest whitespace would remove nearly all of it", () => {
  const snippet = sessionSearchSnippet("x".repeat(100) + " Needle " + "y".repeat(100), "needle")!;
  expect(snippet).toEqual({
    before: "x".repeat(59) + " ",
    match: "Needle",
    after: " " + "y".repeat(59),
    cutBefore: true,
    cutAfter: true,
  });
});
it("finds a match near the end of a reply at the 200k limit with bounded context", () => {
  const text = "İ" + "x".repeat(MAX_REPLY_TEXT - 12) + "Needle tail";
  expect(text.length).toBe(MAX_REPLY_TEXT);
  expect(sessionSearchSnippet(text, "needle")).toEqual({
    before: "x".repeat(60),
    match: "Needle",
    after: " tail",
    cutBefore: true,
    cutAfter: false,
  });
  expect(sessionSearchSnippet(text, "absent")).toBeUndefined();
});

it("matches cached folded text without normalizing nonmatching originals again", () => {
  const document = sessionSearchDocument({
    ...session,
    messages: [message("user", "Before ΟΣΑ\n NEXT after")],
  });
  const readOriginal = vi.fn(() => {
    throw new Error("Nonmatching original was read");
  });
  Object.defineProperty(document.texts[0], "original", { get: readOriginal });
  expect(document.texts[1].folded).toBe("before οσα next after");
  expect(matchSessionSearch(document, foldSessionSearchText("ΟΣΑ   NEXT"))?.snippet.match).toBe(
    "ΟΣΑ NEXT",
  );
  expect(matchSessionSearch(document, foldSessionSearchText("absent"))).toBeUndefined();
  expect(readOriginal).not.toHaveBeenCalled();
});
