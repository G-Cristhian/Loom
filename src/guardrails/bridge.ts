import type { StorageResult } from "../storage-result.js";
import type { SavedAgent } from "../agents/agent.js";
import type { GuardrailRule } from "./guardrails.js";
import type { HeldItem } from "./held-store.js";

export interface GuardrailsBridge {
  validateRegex(pattern: string): Promise<StorageResult<string | undefined>>;
  saveAgentRules(id: string, rules: GuardrailRule[]): Promise<StorageResult<SavedAgent>>;
  onHeldChanged(callback: () => void): () => void;
  listHeld(): Promise<StorageResult<HeldItem[]>>;
  approve(id: string): Promise<StorageResult<{ ok: true } | { ok: false; error: string }>>;
  discard(id: string): Promise<StorageResult<void>>;
}
