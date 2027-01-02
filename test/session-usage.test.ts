import { expect, it } from "vitest";
import { SESSION_MODEL_PRICING } from "../src/strings.js";
import { addUsage, normalizeUsage, priceUsage } from "../src/sessions/session-usage.js";

it("contains exactly the ten approved model prices with positive finite USD per 1K rates", () => {
  expect(SESSION_MODEL_PRICING).toEqual({
    "claude-sonnet-4": { input: 0.003, output: 0.015 },
    "claude-opus-4": { input: 0.015, output: 0.075 },
    "gpt-5-codex": { input: 0.00125, output: 0.01 },
    "gpt-5.1-codex": { input: 0.00125, output: 0.01 },
    "claude-sonnet-5-5": { input: 0.002, output: 0.01 },
    "claude-opus-5-5": { input: 0.004, output: 0.02 },
    "gpt-6.2-sol": { input: 0.002, output: 0.01 },
    "gpt-6.3-astra": { input: 0.008, output: 0.04 },
    "gemini-3.8-flash": { input: 0.0015, output: 0.0075 },
    "gemini-3.5-flash-lite": { input: 0.0003, output: 0.0025 },
  });
  for (const rates of Object.values(SESSION_MODEL_PRICING)) {
    for (const rate of Object.values(rates)) {
      expect(Number.isFinite(rate)).toBe(true);
      expect(rate).toBeGreaterThan(0);
    }
  }
});

it.each([
  ["claude-opus-5-5", 0.044],
  ["gpt-6.2-sol", 0.022],
  ["gemini-3.8-flash", 0.0165],
] as const)("prices a current %s turn in USD per 1K tokens", (model, estimatedCost) => {
  expect(priceUsage({ tokensIn: 1000, tokensOut: 2000, model })).toEqual({
    tokensIn: 1000,
    tokensOut: 2000,
    model,
    estimatedCost,
  });
});

it("prices a date suffix but preserves the reported model id", () => {
  expect(
    priceUsage({ tokensIn: 1000, tokensOut: 1000, model: "claude-sonnet-4-20250514" }),
  ).toEqual({
    tokensIn: 1000,
    tokensOut: 1000,
    model: "claude-sonnet-4-20250514",
    estimatedCost: 0.018,
  });
});

it("prefers an exact model id over stripping a date suffix", () => {
  const model = "claude-sonnet-4-20250514";
  SESSION_MODEL_PRICING[model] = { input: 1, output: 2 };
  try {
    expect(priceUsage({ tokensIn: 1000, tokensOut: 1000, model }).estimatedCost).toBe(3);
  } finally {
    delete SESSION_MODEL_PRICING[model];
  }
});

it.each([
  "unknown",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "Claude-sonnet-4",
  "claude-sonnet-4-latest",
  "claude-sonnet-4-2025-05-14",
  "claude-sonnet-4-20250514-20250514",
  " claude-sonnet-4",
  "claude-sonnet-4 ",
  "gpt-5",
  "toString",
  "__proto__",
])("keeps tokens without guessing a price for %s", (model) => {
  expect(priceUsage({ tokensIn: 12, tokensOut: 7, model })).toEqual({
    tokensIn: 12,
    tokensOut: 7,
    model,
  });
});

it("rounds to six decimals after each addition instead of recomputing a combined price", () => {
  const turn = priceUsage({ tokensIn: 1, tokensOut: 0, model: "gpt-5-codex" });
  const first = addUsage(undefined, turn);
  expect(first?.estimatedCost).toBe(0.000001);
  expect(addUsage(first, turn)).toEqual({
    tokensIn: 2,
    tokensOut: 0,
    model: "gpt-5-codex",
    estimatedCost: 0.000002,
  });
});

it.each([" claude-sonnet-4", "claude-sonnet-4 "])("normalizes %j before pricing", (model) => {
  const usage = normalizeUsage({ tokensIn: 1000, tokensOut: 1000, model });
  expect(usage).toEqual({ tokensIn: 1000, tokensOut: 1000, model: "claude-sonnet-4" });
  expect(priceUsage(usage!)).toEqual({
    tokensIn: 1000,
    tokensOut: 1000,
    model: "claude-sonnet-4",
    estimatedCost: 0.018,
  });
});

it("skips unchanged totals but keeps zero-token model and cost changes", () => {
  const previous = {
    tokensIn: 12,
    tokensOut: 7,
    model: "claude-sonnet-4",
    estimatedCost: 0.000141,
  };
  const zero = { tokensIn: 0, tokensOut: 0, model: previous.model, estimatedCost: 0 };
  expect(addUsage(previous, zero)).toBeUndefined();
  expect(addUsage(undefined, zero)).toEqual(zero);
  expect(addUsage(previous, { ...zero, model: "claude-opus-4" })).toEqual({
    ...previous,
    model: "claude-opus-4",
  });
  expect(addUsage(previous, { ...zero, estimatedCost: undefined })).toEqual({
    tokensIn: 12,
    tokensOut: 7,
    model: previous.model,
  });
});
