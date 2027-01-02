import type { CodexStatus } from "./codex-bridge.js";

export interface CodexModels {
  models: { id: string; label: string }[];
  defaultModel: string;
}
const chatgpt = [
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-6-luna",
  "gpt-5.6-luna",
];
const apiKey = ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"];

export function fallbackCodexModels(method?: CodexStatus["method"]): CodexModels {
  const models = (method === "apiKey" ? apiKey : chatgpt).map((id) => ({ id, label: id }));
  return { models, defaultModel: "gpt-6-astra" };
}
