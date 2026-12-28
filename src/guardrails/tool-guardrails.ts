import { checkOutput, validGuardrailRule, type GuardrailHit, type GuardrailRule } from "./guardrails.js";
import { S } from "../strings.js";

/** Check both the JSON representation and decoded strings, including nested arguments. */
export function checkToolInput(input: unknown, rules: readonly GuardrailRule[], originalText?: string): GuardrailHit[] {
  const texts = [JSON.stringify(input) ?? "", ...(originalText === undefined ? [] : [originalText])];
  function strings(value: unknown) {
    if (typeof value === "string") texts.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(strings);
  }
  strings(input);
  const hits = new Map<string, GuardrailHit>();
  for (const text of texts) for (const hit of checkOutput(text, rules)) {
    const key = JSON.stringify([hit.ruleId, hit.ruleName, hit.action]);
    if (!hits.has(key) || hit.incomplete) hits.set(key, hit);
  }
  return [...hits.values()];
}

export function blockedToolReason(hits: readonly GuardrailHit[]): string {
  return S.guardrails.blocked([...new Set(hits.map((hit) => hit.ruleName))].join(", "))
    + (hits.some((hit) => hit.incomplete) ? ` ${S.guardrails.toolIncomplete}` : "");
}

export function denyTool(reason: string = S.guardrails.toolCheckFailed): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
}

/** Pure hook decision. Invalid input always produces a denial without private details. */
export function guardrailHookOutput(stdin: string, rules: unknown): string {
  try {
    if (!Array.isArray(rules) || rules.length > 200 || !rules.every(validGuardrailRule)) return denyTool();
    const event: unknown = JSON.parse(stdin);
    if (!event || typeof event !== "object" || Array.isArray(event) || !("tool_input" in event)
      || !event.tool_input || typeof event.tool_input !== "object" || Array.isArray(event.tool_input)) return denyTool();
    const hits = checkToolInput(event.tool_input, rules);
    return hits.length ? denyTool(blockedToolReason(hits)) : "";
  } catch { return denyTool(); }
}
