import { describe, expect, it } from "vitest";
import {
  checkOutput,
  normalizeGuardrailSummary,
  validGuardrailRule,
  validGuardrailRules,
  validateRegex,
  type GuardrailRule,
} from "../src/guardrails/guardrails.js";

const rule = (changes: Partial<GuardrailRule> = {}): GuardrailRule => ({
  id: "one",
  name: "Example",
  type: "phrase",
  pattern: "bad word",
  action: "flag",
  enabled: true,
  ...changes,
});

it("keeps the saved rule limit and unique ids while sharing individual rule validation", () => {
  const rules = Array.from({ length: 100 }, (_, id) => rule({ id: String(id) }));
  expect(validGuardrailRules(rules)).toBe(true);
  expect(validGuardrailRules([...rules, rule()])).toBe(false);
  expect(validGuardrailRules([rule(), rule()])).toBe(false);
  expect(validGuardrailRule(rule())).toBe(true);
  for (const invalid of [
    null,
    [],
    { ...rule(), extra: true },
    { ...rule(), enabled: "yes" },
    { ...rule(), type: "regex", pattern: "(a+)+" },
    { ...rule(), pattern: "" },
  ]) {
    expect(validGuardrailRule(invalid)).toBe(false);
    expect(validGuardrailRules([invalid])).toBe(false);
  }
});

it("keeps old summaries valid and validates optional blocked rules independently of reply hits", () => {
  for (const summary of [
    { rules: ["Private"], held: true },
    { rules: ["Private"], held: false, incomplete: true },
    { rules: [], held: false, blocked: ["Tool rule"] },
    { rules: ["Reply rule"], held: true, blocked: ["Tool rule"] },
  ]) {
    expect(normalizeGuardrailSummary(summary)).toEqual(summary);
  }
  for (const summary of [
    { rules: [], held: false },
    { rules: [], held: true, blocked: ["Tool rule"] },
    { rules: ["Private"], held: false, blocked: [] },
    { rules: [], held: false, blocked: [42] },
  ]) {
    expect(() => normalizeGuardrailSummary(summary)).toThrow();
  }
});

describe("output guardrails", () => {
  it("matches phrases without matching inside words", () => {
    expect(checkOutput("A BAD WORD!", [rule()])).toEqual([
      { ruleId: "one", ruleName: "Example", action: "flag", excerpt: "[redacted]" },
    ]);
    expect(checkOutput("a bad wording", [rule()])).toEqual([]);
    expect(checkOutput("#urgent!", [rule({ pattern: "#urgent", action: "hold" })])[0].action).toBe(
      "hold",
    );
    expect(checkOutput("bad word", [rule({ enabled: false })])).toEqual([]);
  });
  it("checks safe regexes and rejects dangerous and invalid expressions", () => {
    expect(
      checkOutput("order 12345", [rule({ type: "regex", pattern: "order [0-9]+" })]),
    ).toHaveLength(1);
    for (const pattern of ["(a+)+$", "a*a*", "(a|aa)+", "[", "\\1", "a{101}", "a".repeat(129)])
      expect(validateRegex(pattern)).toBeTruthy();
    expect(
      checkOutput("a".repeat(10000) + "!", [rule({ type: "regex", pattern: "(a+)+$" })])[0],
    ).toMatchObject({ action: "flag", incomplete: true });
  });
  it("scans beyond the old limit and records an incomplete check", () => {
    const regex = rule({ type: "regex", pattern: "needle" });
    expect(checkOutput("x".repeat(5000) + "needle", [regex])[0]).toMatchObject({ action: "flag" });
    expect(checkOutput("x".repeat(5000), [regex])).toEqual([]);
    expect(checkOutput("x".repeat(5000), [rule({ type: "regex", pattern: "y+z" })])).toEqual([]);
    expect(
      checkOutput("x".repeat(1000) + " confidential ", [
        rule({ type: "regex", pattern: "\\bconfidential\\b" }),
      ]),
    ).toHaveLength(1);
    expect(checkOutput("x".repeat(1000), [rule({ type: "regex", pattern: "^no$" })])).toEqual([]);
    expect(
      checkOutput(" ".repeat(10000) + "confidential", [
        rule({ type: "regex", pattern: "\\bconfidential\\b" }),
      ]),
    ).toHaveLength(1);
    expect(
      checkOutput("x".repeat(9000), [rule({ type: "regex", pattern: "y+z" })])[0],
    ).toMatchObject({ action: "flag", incomplete: true });
    expect(
      checkOutput("x".repeat(9000), [rule({ type: "regex", pattern: "y+z", action: "hold" })])[0],
    ).toMatchObject({ action: "hold", incomplete: true });
    expect(checkOutput("x".repeat(1020) + "needle", [regex])).toHaveLength(1);
  });
  it.each([
    "sk-abcdefghijklmnop",
    "ghp_abcdefghijklmnop",
    "AKIA1234567890ABCDEF",
    "-----BEGIN RSA PRIVATE KEY-----",
    "api_key=abcdefghijklm",
  ])("detects secret %s", (secret) => {
    expect(checkOutput(secret, [rule({ type: "secrets" })])).toHaveLength(1);
  });
  it("allows built-in detectors without a pattern", () => {
    const { pattern: _pattern, ...builtIn } = rule({ type: "secrets" });
    expect(validGuardrailRules([builtIn])).toBe(true);
    expect(checkOutput("sk-abcdefghijklmnop", [builtIn])).toHaveLength(1);
  });
  it("avoids common secret false positives", () => {
    expect(checkOutput("sk-short api_key=small AKIA123", [rule({ type: "secrets" })])).toEqual([]);
  });
  it.each(["me@example.com", "+1 (415) 555-0123", "020 7946 0958"])(
    "detects contact %s",
    (contact) => {
      expect(checkOutput(contact, [rule({ type: "contact", action: "hold" })])).toHaveLength(1);
    },
  );
  it("does not treat short numbers or malformed email as contact", () => {
    expect(checkOutput("version 123-456 and me@localhost", [rule({ type: "contact" })])).toEqual(
      [],
    );
  });
});

it("scans adversarial 200k replies quickly for contact and secrets", () => {
  const contact = rule({ type: "contact" }),
    secret = rule({ type: "secrets" });
  let state = 1,
    base64 = "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < 200_000; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    base64 += alphabet[state >>> 26];
  }
  for (const text of [
    "a.".repeat(100_000),
    base64,
    "1".repeat(199_999) + "a",
    "@".repeat(200_000),
  ]) {
    const start = performance.now();
    checkOutput(text, [contact, secret]);
    expect(performance.now() - start).toBeLessThan(1000);
  }
});
