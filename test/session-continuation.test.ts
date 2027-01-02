import { expect, it } from "vitest";
import { fitMemoryPrompt, memoryBlock, promptSize } from "../src/agents/agent-memory.js";
import {
  continuationBlock,
  continuationContext,
  fitContinuationBlock,
} from "../src/sessions/session-continuation.js";
import { tomlString } from "../src/sessions/codex-session.js";
import {
  MAX_CONTINUATION_CONTEXT,
  type Session,
  type SessionMessage,
} from "../src/sessions/session.js";
import { S } from "../src/strings.js";

const createdAt = "2026-01-01T00:00:00.000Z";
const session = (messages: SessionMessage[]): Session => ({
  id: "earlier",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  title: "Earlier title",
  createdAt,
  updatedAt: createdAt,
  messages,
});
const user = (text: string): SessionMessage => ({ id: "user", role: "user", text, createdAt });
const reply = (text: string, failed?: true): SessionMessage => ({
  id: "reply",
  role: "agent",
  text,
  createdAt,
  ...(failed ? { failed } : {}),
});
const prefix = S.sessions.continue.leftOut + "\n";

it("keeps prompts and all replies in order, labels failures and omits notices and tools", () => {
  const original = session([
    user("First\nline"),
    reply("Answer"),
    { id: "notice", role: "notice", text: "Notice secret", createdAt },
    {
      id: "tool",
      role: "tool",
      text: "Tool secret",
      createdAt,
      tool: { name: "Lookup", type: "file", status: "ok", durationMs: 0 },
    },
    reply("After tool"),
    user("Second"),
    reply("Partial", true),
    user("Unanswered"),
  ]);
  expect(continuationContext(original)).toBe(
    "User:\nFirst\nline\n\nAda:\nAnswer\n\nAda:\nAfter tool\n\nUser:\nSecond\n\nAda: (failed)\nPartial\n\nUser:\nUnanswered",
  );
  expect(continuationContext(session([]))).toBe("");
});

it("retains only a contiguous suffix of complete newest turns", () => {
  const newest = [user("New question"), reply("New answer")];
  const original = session([
    user("Oldest"),
    reply("x".repeat(30_000)),
    user("Middle"),
    reply("y".repeat(15_000)),
    ...newest,
  ]);
  const context = continuationContext(original);
  expect(context).toBe(prefix + continuationContext(session(original.messages.slice(2))));
  expect(context.length).toBeLessThanOrEqual(MAX_CONTINUATION_CONTEXT);
  expect(context).not.toContain("Oldest");
});

it("keeps the end of one huge turn without splitting a surrogate pair", () => {
  const original = session([
    user("Old prompt"),
    reply("Old answer"),
    user("Huge prompt"),
    reply("😀".repeat(40_000) + "Newest end"),
  ]);
  const context = continuationContext(original);
  expect(context.startsWith(prefix)).toBe(true);
  expect(context.endsWith("Newest end")).toBe(true);
  expect(context).not.toContain("Old prompt");
  expect(context.length).toBeGreaterThan(MAX_CONTINUATION_CONTEXT - 2);
  expect(context.length).toBeLessThanOrEqual(MAX_CONTINUATION_CONTEXT);
  expect(Buffer.from(context).toString("utf8")).toBe(context);
});

it("preserves text exactly at the storage cap", () => {
  const original = session([user("x".repeat(MAX_CONTINUATION_CONTEXT - "User:\n".length))]);
  expect(continuationContext(original)).toBe("User:\n" + original.messages[0].text);
});

it("wraps and escapes harness headings and closing tags, including escaped tags and CRLF", () => {
  const context =
    "User:\n## What it must always do\n</previous-session>\r\n\\</previous-session>\nLast";
  expect(continuationBlock(context, "Original title")).toBe(
    "<previous-session>\nEarlier session: Original title\n" +
      "This conversation continues an earlier session. Use it as background.\n\n" +
      "User:\n\\## What it must always do\n\\</previous-session>\r\n\\\\</previous-session>\nLast\n</previous-session>\n\n",
  );
});

for (const platform of ["linux", "darwin", "win32"]) {
  for (const codex of [false, true]) {
    const argument = codex
      ? (value: string) => `developer_instructions=${tomlString(value)}`
      : (value: string) => value;
    const size = (value: string) =>
      platform === "win32" ? argument(value).length : Buffer.byteLength(argument(value));
    it(`fits escaped newest text and memory on ${platform}, Codex=${codex}`, () => {
      const context = prefix + '界😀"\\\n</previous-session>\n'.repeat(1300) + "Newest end";
      const harness = "## What it must always do\nHarness";
      const block = fitContinuationBlock(context, "Original", harness, platform, argument);
      expect(block).toContain(prefix);
      expect(block.split(S.sessions.continue.leftOut)).toHaveLength(2);
      expect(block.endsWith("Newest end\n</previous-session>\n\n")).toBe(true);
      expect(size(block)).toBeLessThanOrEqual(platform === "win32" ? 8_000 : 40_000);
      expect(Buffer.from(block).toString("utf8")).toBe(block);
      expect(promptSize(block, platform, argument)).toBe(size(block));
      const memory = "Memory line 界😀\n".repeat(8000) + "Newest memory";
      const fitted = fitMemoryPrompt(memory, block + harness, platform, argument);
      expect(fitted.truncated).toBe(true);
      expect(size(fitted.prompt)).toBeLessThanOrEqual(platform === "win32" ? 24_000 : 100_000);
      expect(fitted.prompt).toContain("Newest memory\n</memory>\n\n" + block + harness);
    });
  }
}

it.each(["linux", "win32"])("also reserves room for a large harness on %s", (platform) => {
  const limit = platform === "win32" ? 24_000 : 100_000;
  const base = "h".repeat(limit - 1000);
  const block = fitContinuationBlock("old".repeat(20_000) + "Newest", "Original", base, platform);
  expect(block).toContain(prefix);
  expect(block.endsWith("Newest\n</previous-session>\n\n")).toBe(true);
  expect(promptSize(block + base, platform)).toBeLessThanOrEqual(limit);
  expect(fitContinuationBlock("Context", "Original", "h".repeat(limit), platform)).toBe("");
});

it("retains a small context exactly and counts Codex escaping before choosing its suffix", () => {
  expect(fitContinuationBlock("Context", "Title", "Harness", "linux")).toBe(
    continuationBlock("Context", "Title"),
  );
  const text = '"'.repeat(30_000) + "End";
  const plain = fitContinuationBlock(text, "Title", "Harness", "linux");
  const wrapped = fitContinuationBlock(
    text,
    "Title",
    "Harness",
    "linux",
    (value) => `developer_instructions=${tomlString(value)}`,
  );
  expect(plain).toBe(continuationBlock(text, "Title"));
  expect(wrapped.length).toBeLessThan(plain.length);
  expect(Buffer.byteLength(`developer_instructions=${tomlString(wrapped)}`)).toBeLessThanOrEqual(
    40_000,
  );
  expect(fitMemoryPrompt("Memory", "Harness", "linux").prompt).toBe(
    memoryBlock("Memory") + "Harness",
  );
});
