import { regexMatch, validateRegex } from "../guardrails/guardrails.js";
import { S } from "../strings.js";

export type CheckKind = "contains" | "notContains" | "regex" | "judge";
export interface TestCheck { kind: CheckKind; value: string; ignoreCase?: boolean }
export interface AgentTestCase { id: string; name: string; prompt: string; checks: TestCheck[] }
export interface CheckResult { check: TestCheck; passed: boolean; reason: string }
export interface CaseResult { caseId: string; name: string; status: "passed" | "failed" | "flagged" | "skipped"; checks: CheckResult[]; answer: string; durationMs: number; sessionId?: string; tokensIn?: number; tokensOut?: number; error?: string; held?: true }
export interface TestRun { id: string; startedAt: string; results: CaseResult[] }

export function validTestCases(value: unknown): value is AgentTestCase[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  return value.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const c = item as Record<string, unknown>;
    if (Object.keys(c).some((key) => !["id", "name", "prompt", "checks"].includes(key)) || typeof c.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(c.id) || ids.has(c.id) || typeof c.name !== "string" || !c.name.trim() || c.name.length > 200 || typeof c.prompt !== "string" || !c.prompt.trim() || c.prompt.length > 20000 || !Array.isArray(c.checks) || !c.checks.length || c.checks.length > 50) return false;
    ids.add(c.id);
    return c.checks.every((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const check = item as Record<string, unknown>;
      return !Object.keys(check).some((key) => !["kind", "value", "ignoreCase"].includes(key)) && ["contains", "notContains", "regex", "judge"].includes(check.kind as string) && typeof check.value === "string" && !!check.value.trim() && check.value.length <= (check.kind === "regex" ? 128 : 4000) && (check.ignoreCase === undefined || typeof check.ignoreCase === "boolean") && (check.kind !== "regex" || !validateRegex(check.value));
    });
  });
}

export function parseJudgeReply(reply: string): { passed: boolean; reason: string } {
  try {
    const value = JSON.parse(reply.trim()) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const result = value as Record<string, unknown>;
      if (typeof result.pass === "boolean" && typeof result.reason === "string" && result.reason.trim()) return { passed: result.pass, reason: result.reason.trim().split(/\r?\n/)[0].slice(0, 1000) };
    }
  } catch { /* The judge must return an unambiguous verdict. */ }
  return { passed: false, reason: S.agentTests.invalidJudge };
}

export function evaluateCheck(check: TestCheck, answer: string): CheckResult {
  if (check.kind === "judge") return { check, passed: false, reason: S.agentTests.judgeMissing };
  if (check.kind === "regex") {
    const result = regexMatch(answer, check.value);
    return { check, passed: result === "match", reason: result === "incomplete" ? S.agentTests.regexIncomplete : result === "match" ? S.agentTests.matched : S.agentTests.notMatched };
  }
  const text = check.ignoreCase ? answer.toLocaleLowerCase() : answer;
  const value = check.ignoreCase ? check.value.toLocaleLowerCase() : check.value;
  const found = text.includes(value);
  const passed = check.kind === "contains" ? found : !found;
  return { check, passed, reason: found ? S.agentTests.found : S.agentTests.notFound };
}
