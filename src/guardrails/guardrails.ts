import { S } from "../strings.js";

/** Output rules are kept independent of delivery so every output path can use the same checks. */
export type GuardrailType = "phrase" | "regex" | "secrets" | "contact";
export type GuardrailAction = "flag" | "hold";
export interface GuardrailRule {
  id: string;
  name: string;
  type: GuardrailType;
  pattern?: string;
  action: GuardrailAction;
  enabled: boolean;
}
export interface GuardrailHit { ruleId: string; ruleName: string; action: GuardrailAction; excerpt: string; incomplete?: true }

const MAX_PATTERN = 128;
const MAX_REGEX_TEXT = 200_000;
const MAX_REPEATED_REGEX_TEXT = 8192;

/**
 * Deliberately accept a small regex subset. JavaScript regexes cannot be interrupted,
 * so a length limit on its own does not prevent catastrophic backtracking. Disallow
 * groups, alternatives, backreferences and more than one repetition operator.
 */
export function validateRegex(pattern: string): string | undefined {
  if (!pattern || pattern.length > MAX_PATTERN) return S.guardrails.regexLength;
  let escaped = false, inClass = false, repetitions = 0, atom = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (escaped) {
      if (!inClass && /[1-9k]/.test(char)) return S.guardrails.regexBackreference;
      escaped = false; atom = true; continue;
    }
    if (char === "\\") { escaped = true; continue; }
    if (inClass) { if (char === "]") { inClass = false; atom = true; } continue; }
    if (char === "[") { inClass = true; continue; }
    if ("()|".includes(char)) return S.guardrails.regexGroups;
    if ("*+?{".includes(char)) {
      if (!atom || ++repetitions > 1) return S.guardrails.regexRepetition;
      if (char === "{") {
        const quantifier = pattern.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
        if (!quantifier || Number(quantifier[1]) > 100 || (quantifier[2] && Number(quantifier[2]) > 100)) return S.guardrails.regexRepetitionLimit;
        i += quantifier[0].length - 1;
      }
      atom = false; continue;
    }
    if (char === "}") return S.guardrails.regexInvalid;
    atom = char !== "^" && char !== "$";
  }
  try { new RegExp(pattern, "iu"); } catch { return S.guardrails.regexInvalid; }
  return undefined;
}

const word = (char: string | undefined) => !!char && /[\p{L}\p{N}_]/u.test(char);
function phraseMatch(text: string, phrase: string): boolean {
  if (!phrase) return false;
  const source = text.toLocaleLowerCase(), needle = phrase.toLocaleLowerCase();
  let from = 0;
  while (from <= source.length - needle.length) {
    const index = source.indexOf(needle, from);
    if (index < 0) return false;
    const before = Array.from(source.slice(Math.max(0, index - 2), index)).at(-1);
    const after = Array.from(source.slice(index + needle.length, index + needle.length + 2))[0];
    if ((!word(Array.from(needle)[0]) || !word(before)) && (!word(Array.from(needle).at(-1)) || !word(after))) return true;
    from = index + 1;
  }
  return false;
}

const secrets = /(?:\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[a-z0-9_-]{12,}\b|\bAKIA[A-Z0-9]{16}\b|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[a-z0-9_\-/.+]{12,})/i;
const email = /\b[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\b/i;
const phone = /(?:^|[^\p{L}\p{N}])\+?\d[\d ().-]{7,}\d(?![\p{L}\p{N}])/gu;
function hasContact(text: string): boolean {
  if (email.test(text)) return true;
  for (const match of text.matchAll(phone)) if ((match[0].match(/\d/g)?.length ?? 0) >= 9) return true;
  return false;
}

/** The accepted regex subset has one repeat, but a failed unanchored repeat can
 * still take quadratic time. Limit input before testing the original text. */
function regexMatch(text: string, pattern: string): "match" | "none" | "incomplete" {
  // A repeat can cause quadratic backtracking on a failed unanchored match.
  // Escaped characters and character classes do not introduce repetitions.
  let escaped = false, inClass = false, repeated = false;
  for (const char of pattern) {
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === "[") { inClass = true; continue; }
    if (char === "]" && inClass) { inClass = false; continue; }
    if (!inClass && "*+?{".includes(char)) repeated = true;
  }
  if (text.length > MAX_REGEX_TEXT || (repeated && text.length > MAX_REPEATED_REGEX_TEXT)) return "incomplete";
  return new RegExp(pattern, "iu").test(text) ? "match" : "none";
}

/** Excerpts never include matched text: even phrase or regex matches may contain secrets. */
export function checkOutput(text: string, rules: readonly GuardrailRule[]): GuardrailHit[] {
  const hits: GuardrailHit[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let result: "match" | "none" | "incomplete" = "none";
    switch (rule.type) {
      case "phrase": result = phraseMatch(text, rule.pattern ?? "") ? "match" : "none"; break;
      case "regex": result = validateRegex(rule.pattern ?? "") ? "incomplete" : regexMatch(text, rule.pattern!); break;
      case "secrets": result = secrets.test(text) ? "match" : "none"; break;
      case "contact": result = hasContact(text) ? "match" : "none"; break;
    }
    if (result !== "none") hits.push({ ruleId: rule.id, ruleName: rule.name,
      action: rule.action, excerpt: S.guardrails.redacted,
      ...(result === "incomplete" ? { incomplete: true as const } : {}) });
  }
  return hits;
}

export function validGuardrailRules(value: unknown): value is GuardrailRule[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const rule = item as Record<string, unknown>;
    if (Object.keys(rule).some((key) => !["action", "enabled", "id", "name", "pattern", "type"].includes(key))
      || typeof rule.id !== "string" || !rule.id.trim() || rule.id.length > 200 || ids.has(rule.id)
      || typeof rule.name !== "string" || !rule.name.trim() || rule.name.length > 200
      || (rule.pattern !== undefined && (typeof rule.pattern !== "string" || rule.pattern.length > 128))
      || ((rule.type === "phrase" || rule.type === "regex") && typeof rule.pattern !== "string")
      || !["phrase", "regex", "secrets", "contact"].includes(rule.type as string)
      || !["flag", "hold"].includes(rule.action as string) || typeof rule.enabled !== "boolean"
      || (rule.type === "phrase" && !(rule.pattern as string).trim())
      || (rule.type === "regex" && !!validateRegex(rule.pattern as string))) return false;
    ids.add(rule.id);
  }
  return true;
}

export function effectiveRules(agent: { guardrails?: readonly GuardrailRule[] }, settings: { guardrails?: readonly GuardrailRule[] }): GuardrailRule[] {
  return [...(settings.guardrails ?? []), ...(agent.guardrails ?? [])];
}

/** Error suitable for displaying when a regex is rejected on save. */
export function guardrailRulesError(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const rule of value) {
    if (rule && typeof rule === "object" && rule.type === "regex") {
      const error = validateRegex(typeof rule.pattern === "string" ? rule.pattern : "");
      if (error) return error;
    }
  }
  return undefined;
}
