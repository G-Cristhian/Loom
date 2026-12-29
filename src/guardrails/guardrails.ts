import { StorageError } from "../storage-result.js";
import { object, onlyKeys } from "../text-validation.js";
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
export interface GuardrailSummary { rules: string[]; held: boolean; incomplete?: true; blocked?: string[] }
function validNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 200 && value.every((name) => typeof name === "string" && name.length <= 200);
}
export function normalizeGuardrailSummary(raw: unknown): GuardrailSummary {
  const check = object(raw);
  onlyKeys(check, ["rules", "held", "incomplete", "blocked"]);
  if (check.blocked !== undefined && (!validNames(check.blocked) || !check.blocked.length)) throw new StorageError("invalid");
  if (!validNames(check.rules) || (!check.rules.length && (!check.blocked || check.held))
    || typeof check.held !== "boolean" || (check.incomplete !== undefined && check.incomplete !== true)) throw new StorageError("invalid");
  return { rules: check.rules as string[], held: check.held, ...(check.incomplete ? { incomplete: true } : {}),
    ...(check.blocked ? { blocked: check.blocked as string[] } : {}) };
}
export interface GuardrailHit { ruleId: string; ruleName: string; action: GuardrailAction; excerpt: string; incomplete?: true }
export function uniqueHits(hits: readonly GuardrailHit[], preferIncomplete = false): GuardrailHit[] {
  const unique = new Map<string, GuardrailHit>();
  for (const hit of hits) {
    const key = JSON.stringify([hit.ruleId, hit.ruleName, hit.action]);
    if (!unique.has(key) || (preferIncomplete && hit.incomplete)) unique.set(key, hit);
  }
  return [...unique.values()];
}

const MAX_PATTERN = 128;
const MAX_REGEX_TEXT = 200_000;
const MAX_REPEATED_REGEX_TEXT = 8192;

/**
 * Deliberately accept a small regex subset. JavaScript regexes cannot be interrupted,
 * so a length limit on its own does not prevent catastrophic backtracking. Disallow
 * groups, alternatives, backreferences and more than one repetition operator.
 */
function analyzeRegex(pattern: string): { error?: string; repeated: boolean } {
  let repeated = false;
  function regexError(): string | undefined {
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
    repeated = repetitions > 0;
    return undefined;
  }
  const error = regexError();
  return { error, repeated };
}
export function validateRegex(pattern: string): string | undefined { return analyzeRegex(pattern).error; }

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
const emailWindow = 320;
function hasContact(text: string): boolean {
  // Each @ is examined in a fixed-size window, avoiding unbounded failed scans.
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (email.test(text.slice(Math.max(0, at - emailWindow), at + emailWindow))) return true;
  }
  // Scan maximal runs once; a phone candidate starts at a digit after a non-word boundary.
  const chars = Array.from(text);
  const digit = (c: string) => c >= "0" && c <= "9";
  const allowed = (c: string) => digit(c) || " ().-".includes(c);
  const alnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = 0; i < chars.length;) {
    if (!digit(chars[i]) || (i > 0 && alnum(chars[i - 1]))) { i++; continue; }
    let j = i, digits = 0;
    while (j < chars.length && allowed(chars[j])) {
      if (digit(chars[j]) && ++digits >= 9 && j - i >= 8 && !alnum(chars[j + 1])) return true;
      j++;
    }
    i = Math.max(i + 1, j);
  }
  return false;
}

const regexCache = new Map<string, { error?: string; repeated: boolean; regex?: RegExp }>();
export function regexMatch(text: string, pattern: string, ignoreCase = true): "match" | "none" | "incomplete" {
  let compiled = regexCache.get(`${ignoreCase}:${pattern}`);
  if (!compiled) {
    const analysis = analyzeRegex(pattern);
    compiled = { ...analysis, ...(!analysis.error ? { regex: new RegExp(pattern, ignoreCase ? "iu" : "u") } : {}) };
    if (regexCache.size >= 1000) regexCache.clear();
    regexCache.set(`${ignoreCase}:${pattern}`, compiled);
  }
  if (compiled.error || text.length > MAX_REGEX_TEXT || (compiled.repeated && text.length > MAX_REPEATED_REGEX_TEXT)) return "incomplete";
  return compiled.regex!.test(text) ? "match" : "none";
}

/** Excerpts never include matched text: even phrase or regex matches may contain secrets. */
export function checkOutput(text: string, rules: readonly GuardrailRule[]): GuardrailHit[] {
  const hits: GuardrailHit[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let result: "match" | "none" | "incomplete" = "none";
    switch (rule.type) {
      case "phrase": result = phraseMatch(text, rule.pattern ?? "") ? "match" : "none"; break;
      case "regex": result = regexMatch(text, rule.pattern ?? ""); break;
      case "secrets": result = secrets.test(text) ? "match" : "none"; break;
      case "contact": result = hasContact(text) ? "match" : "none"; break;
    }
    if (result !== "none") hits.push({ ruleId: rule.id, ruleName: rule.name,
      action: rule.action, excerpt: S.guardrails.redacted,
      ...(result === "incomplete" ? { incomplete: true as const } : {}) });
  }
  return hits;
}

export function validGuardrailRule(value: unknown): value is GuardrailRule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rule = value as Record<string, unknown>;
  return !(Object.keys(rule).some((key) => !["action", "enabled", "id", "name", "pattern", "type"].includes(key))
      || typeof rule.id !== "string" || !rule.id.trim() || rule.id.length > 200
      || typeof rule.name !== "string" || !rule.name.trim() || rule.name.length > 200
      || (rule.pattern !== undefined && (typeof rule.pattern !== "string" || rule.pattern.length > 128))
      || ((rule.type === "phrase" || rule.type === "regex") && typeof rule.pattern !== "string")
      || !["phrase", "regex", "secrets", "contact"].includes(rule.type as string)
      || !["flag", "hold"].includes(rule.action as string) || typeof rule.enabled !== "boolean"
      || (rule.type === "phrase" && !(rule.pattern as string).trim())
      || (rule.type === "regex" && !!validateRegex(rule.pattern as string)));
}

export function validGuardrailRules(value: unknown): value is GuardrailRule[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  for (const rule of value) {
    if (!validGuardrailRule(rule) || ids.has(rule.id)) return false;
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
