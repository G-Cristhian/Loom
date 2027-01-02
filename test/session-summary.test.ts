import { expect, it } from "vitest";
import { RUN_TIMEOUT_MS, RUN_TIMEOUT_GRACE_MS } from "../src/turn-timeouts.js";
import {
  MAX_SESSION_MESSAGES,
  sessionSummary,
  type Session,
  type SessionMessage,
} from "../src/sessions/session.js";

const now = Date.parse("2026-03-10T12:00:00.000Z");
const iso = (time: number) => new Date(time).toISOString();
const message = (
  role: Exclude<SessionMessage["role"], "tool">,
  time = now - 60_000,
): SessionMessage => ({ id: `${role}-${time}`, role, text: role, createdAt: iso(time) });
const session = (messages: SessionMessage[]): Session => ({
  id: "session",
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude",
  title: "Hello",
  createdAt: iso(now - 86_400_000),
  updatedAt: iso(now),
  messages,
});

it("counts successes, failures with text, consecutive users and unanswered old runs, ignoring notices and stray replies", () => {
  const messages: SessionMessage[] = [
    message("agent"),
    message("notice"),
    message("user", now - 5000),
    message("notice"),
    message("agent", now - 4000),
    message("agent"),
    message("user", now - 3000),
    message("notice"),
    { ...message("agent", now - 1000), role: "agent", failed: true },
    message("user", now - 999),
    message("notice"),
    message("user", now - RUN_TIMEOUT_MS - RUN_TIMEOUT_GRACE_MS),
    message("notice"),
  ];
  expect(sessionSummary(session(messages), now).runs).toEqual([
    { started: iso(now - 5000), durationMs: 1000, failed: false },
    { started: iso(now - 3000), durationMs: 2000, failed: true },
    { started: iso(now - 999), failed: true },
    { started: iso(now - RUN_TIMEOUT_MS - RUN_TIMEOUT_GRACE_MS), failed: true },
  ]);
});

it.each([
  [-RUN_TIMEOUT_GRACE_MS - 1, 0],
  [-RUN_TIMEOUT_GRACE_MS, 0],
  [-1, 0],
  [0, 1],
  [1, 1],
])(
  "excludes only an unanswered final user younger than the timeout plus grace (%i ms from cutoff)",
  (offset, count) => {
    const started = now - RUN_TIMEOUT_MS - RUN_TIMEOUT_GRACE_MS - offset;
    expect(
      sessionSummary(session([message("user", started), message("notice")]), now).runs,
    ).toHaveLength(count);
  },
);

it("counts a replied recent turn immediately and leaves a future unanswered turn out", () => {
  expect(sessionSummary(session([message("user", now), message("agent", now)]), now).runs).toEqual([
    { started: iso(now), durationMs: 0, failed: false },
  ]);
  expect(sessionSummary(session([message("user", now + 1)]), now).runs).toEqual([]);
});

it.each([
  ["bad", iso(now)],
  [iso(now), "bad"],
  [iso(now), iso(now - 1)],
])("ignores an invalid duration from %s to %s", (started, ended) => {
  expect(
    sessionSummary(
      session([
        { ...message("user"), createdAt: started },
        { ...message("agent"), createdAt: ended },
      ]),
      now,
    ).runs,
  ).toEqual([{ started, failed: false }]);
});

it("counts an unparseable unanswered start as a failure rather than indefinitely running", () => {
  expect(sessionSummary(session([{ ...message("user"), createdAt: "bad" }]), now).runs).toEqual([
    { started: "bad", failed: true },
  ]);
});

it("keeps all runs within the existing session message cap without copying transcript text", () => {
  const messages = Array.from({ length: MAX_SESSION_MESSAGES }, (_, index) =>
    message("user", now - RUN_TIMEOUT_MS - RUN_TIMEOUT_GRACE_MS - index),
  );
  const result = sessionSummary(session(messages), now);
  expect(result.runs).toHaveLength(MAX_SESSION_MESSAGES);
  expect(result).not.toHaveProperty("messages");
  expect(result.runs.every((run) => Object.keys(run).sort().join(",") === "failed,started")).toBe(
    true,
  );
});

it("handles empty, notice-only and old sessions without usage and never mutates the source", () => {
  for (const messages of [[], [message("notice")], [message("user"), message("agent")]]) {
    const saved = session(messages);
    const before = structuredClone(saved);
    const result = sessionSummary(saved, now);
    expect(result.createdAt).toBe(saved.createdAt);
    expect(result).not.toHaveProperty("usage");
    if (result.runs[0]) result.runs[0].failed = true;
    expect(saved).toEqual(before);
  }
});
