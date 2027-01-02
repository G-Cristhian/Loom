import { regexMatch, validateRegex } from "../guardrails/guardrails.js";
import { fieldText, object, onlyKeys } from "../text-validation.js";
import { S } from "../strings.js";

export const CHECK_KINDS = ["contains", "notContains", "regex", "judge"] as const;
export const MAX_TEST_RUNS = 50;
export type CheckKind = (typeof CHECK_KINDS)[number];
export interface TestCheck {
  kind: CheckKind;
  value: string;
  ignoreCase?: boolean;
}
export interface AgentTestCase {
  id: string;
  name: string;
  prompt: string;
  checks: TestCheck[];
}
export interface CheckResult {
  check: TestCheck;
  passed: boolean;
  reason: string;
}
export interface CaseResult {
  caseId: string;
  name: string;
  status: "passed" | "failed" | "flagged" | "skipped";
  checks: CheckResult[];
  answer: string;
  durationMs: number;
  sessionId?: string;
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
  held?: true;
}
export interface TestRun {
  id: string;
  startedAt: string;
  results: CaseResult[];
}

function validCheck(input: unknown): boolean {
  const check = object(input);
  onlyKeys(check, ["kind", "value", "ignoreCase"]);
  if (!CHECK_KINDS.includes(check.kind as CheckKind)) return false;
  fieldText(check.value, {
    kind: "multiline",
    maxLength: check.kind === "regex" ? 128 : 4000,
    required: true,
  });
  return (
    (check.ignoreCase === undefined || typeof check.ignoreCase === "boolean") &&
    (check.kind !== "regex" || !validateRegex(check.value as string))
  );
}
export function validTestCases(value: unknown): value is AgentTestCase[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  try {
    return value.every((input) => {
      const item = object(input);
      onlyKeys(item, ["id", "name", "prompt", "checks"]);
      if (
        typeof item.id !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(item.id) ||
        ids.has(item.id)
      )
        return false;
      ids.add(item.id);
      fieldText(item.name, { kind: "text", maxLength: 200, required: true });
      fieldText(item.prompt, { kind: "multiline", maxLength: 20000, required: true });
      return (
        Array.isArray(item.checks) &&
        item.checks.length > 0 &&
        item.checks.length <= 50 &&
        item.checks.every(validCheck)
      );
    });
  } catch {
    return false;
  }
}

export function parseJudgeReply(reply: string): { passed: boolean; reason: string } {
  try {
    const value = JSON.parse(reply.trim()) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const result = value as Record<string, unknown>;
      if (
        typeof result.pass === "boolean" &&
        typeof result.reason === "string" &&
        result.reason.trim()
      )
        return {
          passed: result.pass,
          reason: result.reason.trim().split(/\r?\n/)[0].slice(0, 1000),
        };
    }
  } catch {}
  return { passed: false, reason: S.agentTests.invalidJudge };
}

export function evaluateCheck(check: TestCheck, answer: string): CheckResult {
  if (check.kind === "judge") return { check, passed: false, reason: S.agentTests.judgeMissing };
  if (check.kind === "regex") {
    const result = regexMatch(answer, check.value, check.ignoreCase ?? false);
    return {
      check,
      passed: result === "match",
      reason:
        result === "incomplete"
          ? S.agentTests.regexIncomplete
          : result === "match"
            ? S.agentTests.matched
            : S.agentTests.notMatched,
    };
  }
  const text = check.ignoreCase ? answer.toLocaleLowerCase() : answer;
  const value = check.ignoreCase ? check.value.toLocaleLowerCase() : check.value;
  const found = text.includes(value);
  const passed = check.kind === "contains" ? found : !found;
  return { check, passed, reason: found ? S.agentTests.found : S.agentTests.notFound };
}
