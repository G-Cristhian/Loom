import { expect, it } from "vitest";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  traceText,
  normalizeTrace,
  traceSummary,
  type SessionTrace,
} from "../src/sessions/session-trace.js";
import { SessionFileStore } from "../src/session-files.js";

it.each(["flagged", "held", "approved", "discarded", "blocked"] as const)(
  "loads the %s guardrail outcome",
  async (outcome) => {
    const root = await fs.mkdtemp(join(tmpdir(), "loom-trace-"));
    try {
      const store = new SessionFileStore(root);
      await store.initialize();
      const session = await store.create({
        agentId: "ada",
        agentName: "Ada",
        agentBackend: "claude",
        text: "Hello",
      });
      const startedAt = new Date().toISOString();
      const trace: SessionTrace = {
        version: 1,
        sessionId: session.id,
        startedAt,
        end: { reason: "finished" },
        steps: [{ kind: "guardrail", startedAt, rules: ["Private"], action: "hold", outcome }],
      };
      await fs.writeFile(join(root, "sessions", session.id, "trace.json"), JSON.stringify(trace));
      expect(await store.trace(session.id)).toEqual(trace);
      expect(normalizeTrace(trace)).toEqual(trace);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  },
);

it("redacts secrets before truncating text on UTF-8 boundaries", () => {
  const text = traceText("sk-1234567890 Bearer secret-value api_key=private " + "é".repeat(5000));
  expect(text).not.toContain("1234567890");
  expect(text).not.toContain("secret-value");
  expect(text).not.toContain("private");
  expect(
    traceText('{"OPENAI_API_KEY":"two secret words", "token": "sensitive value"}'),
  ).not.toMatch(/two secret words|sensitive value/);
  expect(text).toContain("[redacted]");
  expect(text).toContain("[truncated]");
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096 + Buffer.byteLength(" [truncated]"));
});
it("loads absent or corrupt traces without affecting the session", async () => {
  const root = await fs.mkdtemp(join(tmpdir(), "loom-trace-"));
  try {
    const store = new SessionFileStore(root);
    await store.initialize();
    const session = await store.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "Hello",
    });
    expect(await store.trace(session.id)).toBeNull();
    await fs.writeFile(join(root, "sessions", session.id, "trace.json"), "{bad");
    expect(await store.trace(session.id)).toBeNull();
    expect((await store.get(session.id)).id).toBe(session.id);
    expect(() =>
      normalizeTrace({
        version: 1,
        sessionId: session.id,
        startedAt: new Date().toISOString(),
        end: { reason: "finished" },
        steps: [{ kind: "bad" }],
      }),
    ).toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("redacts JSON keys and query tokens", () => {
  expect(traceText('{"api_key": "x"} token=abc')).toBe(
    '{"api_key": "[redacted]"} token=[redacted]',
  );
});

it("uses the same merged step intervals for live and finished duration across turns", () => {
  const startedAt = "2026-01-01T00:00:00.000Z";
  const trace: SessionTrace = {
    version: 1,
    sessionId: "s",
    startedAt,
    end: { reason: "unknown" },
    steps: [
      {
        kind: "model",
        startedAt,
        endedAt: "2026-01-01T00:00:40.000Z",
        durationMs: 40000,
        tokensIn: 10,
        tokensOut: 5,
      },
      {
        kind: "tool",
        name: "Earlier",
        input: "",
        output: "",
        startedAt,
        endedAt: "2026-01-01T00:00:10.000Z",
        durationMs: 10000,
      },
      { kind: "model", startedAt: "2026-01-01T02:00:00.000Z" },
      {
        kind: "tool",
        name: "Current",
        input: "",
        output: "",
        startedAt: "2026-01-01T02:00:02.000Z",
      },
    ],
  };
  const endedAt = "2026-01-01T02:00:05.000Z",
    now = Date.parse(endedAt);
  const live = traceSummary(trace, now);
  expect(live.durationMs).toBe(45000);
  expect(live.stepDurations).toEqual([40000, 10000, 5000, 3000]);
  expect(live.tokens).toBe(15);
  expect(traceSummary(trace).durationMs).toBe(40000);
  const finished: SessionTrace = {
    ...trace,
    end: { reason: "finished" },
    steps: trace.steps.map((step, index) =>
      index < 2 ? step : { ...step, endedAt, durationMs: now - Date.parse(step.startedAt) },
    ),
  };
  expect(traceSummary(finished).durationMs).toBe(live.durationMs);
  expect(traceSummary(finished).stepDurations).toEqual(live.stepDurations);
});

it("times only open steps at or after the newest open model, excluding notices", () => {
  const startedAt = "2026-01-01T00:00:00.000Z",
    current = "2026-01-04T04:00:00.000Z";
  const trace: SessionTrace = {
    version: 1,
    sessionId: "s",
    startedAt,
    end: { reason: "unknown" },
    steps: [
      { kind: "model", startedAt: current },
      { kind: "model", startedAt },
      { kind: "tool", name: "Old", input: "", output: "", startedAt },
      { kind: "notice", text: "Current notice", startedAt: current },
      { kind: "helper", name: "Current", task: "", status: "running", startedAt: current },
    ],
  };
  const summary = traceSummary(trace, Date.parse(current) + 5000);
  expect(summary.durationMs).toBe(5000);
  expect(summary.stepDurations).toEqual([5000, undefined, undefined, undefined, 5000]);
  expect(traceSummary(trace, Date.parse(current) - 1000).durationMs).toBe(0);
  expect(traceSummary(trace).stepDurations).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});

it("does not time open steps without an open model to identify the current run", () => {
  const startedAt = "2026-01-01T00:00:00.000Z";
  const trace: SessionTrace = {
    version: 1,
    sessionId: "s",
    startedAt,
    end: { reason: "unknown" },
    steps: [
      { kind: "model", startedAt, endedAt: "2026-01-01T00:00:01.000Z", durationMs: 1000 },
      { kind: "tool", name: "Old", input: "", output: "", startedAt },
    ],
  };
  expect(traceSummary(trace, Date.parse(startedAt) + 10000)).toMatchObject({
    durationMs: 1000,
    stepDurations: [1000, undefined],
  });
});
