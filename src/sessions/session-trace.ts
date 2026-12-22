/** The persisted trace deliberately contains only bounded, redacted text. */
export type TraceEnd = { reason: "finished" | "cancelled" | "unknown" } | { reason: "error"; message: string } | { reason: "limit"; limit: string };
type Timed = { startedAt: string; endedAt?: string; durationMs?: number; tokensIn?: number; tokensOut?: number };
export type TraceStep =
  | (Timed & { kind: "model" })
  | (Timed & { kind: "tool"; name: string; input: string; output: string })
  | (Timed & { kind: "knowledge"; query: string; passages: { source: string; snippet: string }[]; status: "returned" | "skipped" | "timedOut" });
export interface SessionTrace { version: 1; sessionId: string; startedAt: string; end: TraceEnd; steps: TraceStep[] }

export function traceText(value: unknown, maxBytes = 4096): string {
  let text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  text = text.replace(/\b([a-z0-9_]*api[_-]?key|access[_-]?token|token|authorization|secret|password)(["']?\s*[:=]\s*)(["'])(.*?)\3/gi, "$1$2$3[redacted]$3")
    .replace(/\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}/gi, "[redacted]")
    .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [redacted]")
    .replace(/\b([a-z0-9_]*api[_-]?key|access[_-]?token|token|authorization|secret|password)(["']?\s*[:=]\s*["']?)([^\s"',;&}]+)/gi, "$1$2[redacted]");
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let result = "", bytes = 0;
  for (const char of text) { const size = encoder.encode(char).length; if (bytes + size > maxBytes) break; result += char; bytes += size; }
  return result + " [truncated]";
}

export function normalizeTrace(value: unknown): SessionTrace {
  if (!value || typeof value !== "object") throw new Error("Invalid trace");
  const trace = value as SessionTrace;
  const date = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
  const count = (v: unknown) => v === undefined || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  if (trace.version !== 1 || typeof trace.sessionId !== "string" || !date(trace.startedAt) || !trace.end || !Array.isArray(trace.steps) || trace.steps.length > 10000) throw new Error("Invalid trace");
  if (!(["finished", "cancelled", "unknown", "error", "limit"] as string[]).includes(trace.end.reason)
    || (trace.end.reason === "error" && typeof trace.end.message !== "string") || (trace.end.reason === "limit" && typeof trace.end.limit !== "string")) throw new Error("Invalid trace");
  for (const step of trace.steps) {
    if (!step || !date(step.startedAt) || (step.endedAt !== undefined && !date(step.endedAt)) || !count(step.durationMs) || !count(step.tokensIn) || !count(step.tokensOut)) throw new Error("Invalid trace");
    if (step.kind === "tool") { if (typeof step.name !== "string" || typeof step.input !== "string" || typeof step.output !== "string") throw new Error("Invalid trace"); }
    else if (step.kind === "knowledge") { if (typeof step.query !== "string" || !["returned", "skipped", "timedOut"].includes(step.status) || !Array.isArray(step.passages) || !step.passages.every((p) => p && typeof p.source === "string" && typeof p.snippet === "string")) throw new Error("Invalid trace"); }
    else if (step.kind !== "model") throw new Error("Invalid trace");
  }
  return trace;
}
