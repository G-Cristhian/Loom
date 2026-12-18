import { SESSION_MODEL_PRICING } from "../strings.js";
import { fieldText, object } from "../text-validation.js";

export interface SessionUsage { tokensIn: number; tokensOut: number; model: string; estimatedCost?: number }

export const validTokenCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function normalizeUsage(input: unknown): SessionUsage | undefined {
  if (input === undefined) return;
  try {
    const raw = object(input);
    if (!validTokenCount(raw.tokensIn) || !validTokenCount(raw.tokensOut)) return;
    const model = fieldText(raw.model, { kind: "text", maxLength: 200, required: true });
    if (raw.estimatedCost !== undefined && (typeof raw.estimatedCost !== "number" || !Number.isFinite(raw.estimatedCost) || raw.estimatedCost < 0)) return;
    return { tokensIn: raw.tokensIn, tokensOut: raw.tokensOut, model,
      ...(raw.estimatedCost === undefined ? {} : { estimatedCost: raw.estimatedCost }) };
  } catch { return; }
}

export function singleUsageModel(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  const models = Object.keys(input);
  return models.length === 1 ? models[0] : undefined;
}

/** Price only the finishing turn; previously saved costs are never recalculated. */
export function priceUsage(usage: SessionUsage): SessionUsage {
  const model = Object.hasOwn(SESSION_MODEL_PRICING, usage.model) ? usage.model : usage.model.replace(/-\d{8}$/, "");
  if (!Object.hasOwn(SESSION_MODEL_PRICING, model)) return usage;
  const rate = SESSION_MODEL_PRICING[model];
  const estimatedCost = usage.tokensIn / 1000 * rate.input + usage.tokensOut / 1000 * rate.output;
  return { ...usage, ...(Number.isFinite(estimatedCost) && estimatedCost >= 0 ? { estimatedCost } : {}) };
}

export function addUsage(previous: SessionUsage | undefined, turn: SessionUsage): SessionUsage | undefined {
  const tokensIn = (previous?.tokensIn ?? 0) + turn.tokensIn;
  const tokensOut = (previous?.tokensOut ?? 0) + turn.tokensOut;
  if (!validTokenCount(tokensIn) || !validTokenCount(tokensOut)) return;
  // A saved total without cost means at least one reported turn could not be priced.
  const cost = turn.estimatedCost !== undefined && (!previous || previous.estimatedCost !== undefined)
    ? Number(((previous?.estimatedCost ?? 0) + turn.estimatedCost).toFixed(6)) : undefined;
  const estimatedCost = cost !== undefined && Number.isFinite(cost) ? cost : undefined;
  if (previous && tokensIn === previous.tokensIn && tokensOut === previous.tokensOut
    && turn.model === previous.model && estimatedCost === previous.estimatedCost) return;
  return { tokensIn, tokensOut, model: turn.model, ...(estimatedCost === undefined ? {} : { estimatedCost }) };
}
