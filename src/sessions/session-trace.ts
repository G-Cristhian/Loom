import { S } from "../strings.js";
export type TraceEnd =
  | { reason: "finished" | "cancelled" | "unknown" }
  | { reason: "error"; message: string }
  | { reason: "limit"; limit: string };
type Timed = {
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  tokensIn?: number;
  tokensOut?: number;
};
export type TraceStep =
  | (Timed & {
      kind: "guardrail";
      rules: string[];
      action: "flag" | "hold";
      outcome: "blocked" | "flagged" | "held" | "approved" | "discarded";
    })
  | (Timed & { kind: "judge"; passed: boolean; reason: string })
  | (Timed & { kind: "model" })
  | (Timed & { kind: "notice"; text: string })
  | (Timed & {
      kind: "helper";
      name: string;
      task: string;
      status: "running" | "ok" | "failed" | "refused" | "held" | "stopped";
      childSessionId?: string;
      estimatedCost?: number;
    })
  | (Timed & { kind: "tool"; name: string; input: string; output: string })
  | (Timed & {
      kind: "knowledge";
      query: string;
      passages: { source: string; snippet: string }[];
      status: "returned" | "skipped" | "timedOut";
      alreadyInConversation?: number;
    });
export interface SessionTrace {
  version: 1;
  sessionId: string;
  startedAt: string;
  end: TraceEnd;
  steps: TraceStep[];
  truncated?: boolean;
}

function redact(text: string): string {
  return text
    .replace(
      /\b([a-z0-9_]*api[_-]?key|access[_-]?token|token|authorization|secret|password)(["']?\s*[:=]\s*)(?:(["'])(.*?)\3|([^\s"',;&}]+))/gi,
      (_match, key, sep, quote) => `${key}${sep}${quote ?? ""}[redacted]${quote ?? ""}`,
    )
    .replace(/\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/gi, "[redacted]")
    .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]");
}

export function traceText(value: unknown, maxBytes = 4096): string {
  const text = redact(
    typeof value === "string"
      ? value
      : (JSON.stringify(value, (_key, item) => (typeof item === "string" ? redact(item) : item)) ??
          ""),
  );
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let result = "",
    bytes = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result + " [truncated]";
}

export function normalizeTrace(value: unknown): SessionTrace {
  const fail = (): never => {
    throw new Error("Invalid trace");
  };
  if (!value || typeof value !== "object") fail();
  const trace = value as SessionTrace;
  const date = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
  const count = (v: unknown) =>
    v === undefined || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  if (trace.version !== 1) fail();
  if (typeof trace.sessionId !== "string") fail();
  if (!date(trace.startedAt)) fail();
  if (!trace.end || typeof trace.end !== "object") fail();
  if (!Array.isArray(trace.steps) || trace.steps.length > 10000) fail();
  if (trace.truncated !== undefined && typeof trace.truncated !== "boolean") fail();
  if (
    !(["finished", "cancelled", "unknown", "error", "limit"] as string[]).includes(trace.end.reason)
  )
    fail();
  if (trace.end.reason === "error" && typeof trace.end.message !== "string") fail();
  if (trace.end.reason === "limit" && typeof trace.end.limit !== "string") fail();
  for (const step of trace.steps) {
    if (!step || typeof step !== "object") fail();
    if (!date(step.startedAt)) fail();
    if (step.endedAt !== undefined && !date(step.endedAt)) fail();
    if (!count(step.durationMs)) fail();
    if (!count(step.tokensIn)) fail();
    if (!count(step.tokensOut)) fail();
    if (step.kind === "helper") {
      if (
        typeof step.name !== "string" ||
        typeof step.task !== "string" ||
        !["running", "ok", "failed", "refused", "held", "stopped"].includes(step.status)
      )
        fail();
      if (step.childSessionId !== undefined && typeof step.childSessionId !== "string") fail();
      if (
        step.estimatedCost !== undefined &&
        (typeof step.estimatedCost !== "number" ||
          !Number.isFinite(step.estimatedCost) ||
          step.estimatedCost < 0)
      )
        fail();
    } else if (step.kind === "tool") {
      if (typeof step.name !== "string") fail();
      if (typeof step.input !== "string") fail();
      if (typeof step.output !== "string") fail();
    } else if (step.kind === "knowledge") {
      if (!count(step.alreadyInConversation)) fail();
      if (typeof step.query !== "string") fail();
      if (!["returned", "skipped", "timedOut"].includes(step.status)) fail();
      if (!Array.isArray(step.passages)) fail();
      if (
        !step.passages.every(
          (p) => p && typeof p.source === "string" && typeof p.snippet === "string",
        )
      )
        fail();
    } else if (step.kind === "guardrail") {
      if (
        !Array.isArray(step.rules) ||
        !step.rules.length ||
        step.rules.length > 200 ||
        !step.rules.every((name) => typeof name === "string" && name.length <= 4096)
      )
        fail();
      if (
        !["flag", "hold"].includes(step.action) ||
        !["blocked", "flagged", "held", "approved", "discarded"].includes(step.outcome)
      )
        fail();
    } else if (step.kind === "judge") {
      if (typeof step.passed !== "boolean" || typeof step.reason !== "string") fail();
    } else if (step.kind === "notice") {
      if (typeof step.text !== "string") fail();
    } else if (step.kind !== "model") fail();
  }
  return trace;
}

export function traceSummary(trace: SessionTrace, now?: number) {
  const isOpen = (step: TraceStep) => !step.endedAt && step.durationMs === undefined;
  const liveStart = trace.steps.reduce(
    (start, step) =>
      step.kind === "model" && isOpen(step) ? Math.max(start, Date.parse(step.startedAt)) : start,
    -Infinity,
  );
  const timings = trace.steps.map((step) => {
    const start = Date.parse(step.startedAt);
    const liveEnd =
      now !== undefined &&
      liveStart !== -Infinity &&
      isOpen(step) &&
      step.kind !== "notice" &&
      start >= liveStart
        ? Math.max(start, now)
        : undefined;
    return {
      start,
      end: step.endedAt ? Date.parse(step.endedAt) : liveEnd,
      durationMs: step.durationMs ?? (liveEnd === undefined ? undefined : liveEnd - start),
    };
  });
  const intervals = timings
    .filter((step) => step.end !== undefined)
    .map((step) => [step.start, step.end!] as const)
    .sort((a, b) => a[0] - b[0]);
  let durationMs = 0,
    end = 0;
  for (const [start, stop] of intervals) {
    durationMs += Math.max(0, stop - Math.max(start, end));
    end = Math.max(end, stop);
  }
  const counted = trace.steps.filter(
    (step) => step.tokensIn !== undefined && step.tokensOut !== undefined,
  );
  return {
    durationMs,
    stepDurations: timings.map((step) => step.durationMs),
    tokens: counted.length
      ? counted.reduce((n, step) => n + step.tokensIn! + step.tokensOut!, 0)
      : undefined,
    steps: trace.steps.length,
    end: trace.end,
  };
}

export function traceEndText(end: TraceEnd): string {
  const label = S.sessions.trace.reasons[end.reason];
  return end.reason === "error"
    ? `${label}: ${end.message}`
    : end.reason === "limit"
      ? `${label}: ${end.limit}`
      : label;
}
export function traceStepLabel(step: TraceStep): string {
  const t = S.sessions.trace;
  return step.kind === "notice"
    ? step.text
    : step.kind === "helper"
      ? S.helpers.asked(step.name)
      : step.kind === "judge"
        ? `${S.agentTests.judge}: ${step.passed ? S.agentTests.passed : S.agentTests.failed} — ${step.reason}`
        : step.kind === "model"
          ? t.model
          : step.kind === "tool"
            ? `${t.tool}: ${step.name}`
            : step.kind === "guardrail"
              ? `${t.guardrail}: ${t.guardrailOutcomes[step.outcome]} — ${step.rules.join(", ")}`
              : t.knowledge;
}
export function traceExportLines(trace: SessionTrace): string[] {
  const t = S.sessions.trace,
    summary = traceSummary(trace);
  return [
    `${t.duration}: ${t.milliseconds(summary.durationMs)} · ${t.tokens}: ${summary.tokens?.toLocaleString() ?? "—"} · ${t.steps}: ${summary.steps} · ${t.ended}: ${traceEndText(summary.end)}`,
    ...(trace.truncated ? [t.truncated] : []),
    ...trace.steps.map(
      (step) =>
        `${traceStepLabel(step)} · ${step.durationMs === undefined ? "—" : t.milliseconds(step.durationMs)} · ${step.tokensIn === undefined || step.tokensOut === undefined ? "—" : t.tokenCount(step.tokensIn + step.tokensOut)}`,
    ),
  ];
}
