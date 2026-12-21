import type { AgentFileStore } from "./agent-files.js";
import { CHUNK_SIZE } from "./agents/knowledge-limits.js";
import { KNOWLEDGE_DIMENSIONS } from "./agents/knowledge-vectors.js";
import type { Embedder } from "./knowledge-embed.js";

export const KNOWLEDGE_SEARCH_BUDGET_MS = 3_000;
export interface KnowledgeMatch { file: string; text: string; score: number }

/** Also guards injected search implementations at the session boundary. */
export async function withKnowledgeSearchBudget(
  work: (signal: AbortSignal, expired: () => boolean) => Promise<KnowledgeMatch[]>,
  signal?: AbortSignal, budgetMs = KNOWLEDGE_SEARCH_BUDGET_MS,
): Promise<KnowledgeMatch[]> {
  if (signal?.aborted) return [];
  const controller = new AbortController();
  const deadline = performance.now() + budgetMs;
  const expired = () => controller.signal.aborted || performance.now() >= deadline;
  let cancel!: () => void;
  const cancelled = new Promise<KnowledgeMatch[]>((resolve) => {
    cancel = () => { controller.abort(); resolve([]); };
  });
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, budgetMs);
  try {
    const matches = await Promise.race([work(controller.signal, expired), cancelled]);
    if (expired()) { controller.abort(); return []; }
    return matches;
  } catch { return []; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

export class KnowledgeSearch {
  constructor(
    private readonly store: Pick<AgentFileStore, "get" | "readKnowledgeIndex" | "knowledgeVectorsReady" | "readKnowledgeVectors">,
    private readonly embedder: Embedder,
    private readonly budgetMs = KNOWLEDGE_SEARCH_BUDGET_MS,
  ) {}

  search(agentId: string, prompt: string, signal?: AbortSignal): Promise<KnowledgeMatch[]> {
    return withKnowledgeSearchBudget(async (signal, expired) => {
      const text = prompt.trim().slice(0, CHUNK_SIZE * 4);
      if (!text || this.embedder.unavailable || expired()) return [];
      const agent = await this.store.get(agentId);
      if (!agent?.knowledgeBase || expired()) return [];
      const index = await this.store.readKnowledgeIndex(agentId);
      if (!index?.chunks.length || index.folder !== agent.knowledgeBase.folder || expired()) return [];
      if (!await this.store.knowledgeVectorsReady(agentId, index) || expired()) return [];
      const stored = await this.store.readKnowledgeVectors(agentId);
      if (!stored || stored.chunks !== index.chunks || this.embedder.unavailable || expired()) return [];
      const [query] = await this.embedder.embed([text], { priority: true, signal });
      if (expired()) return [];
      const norm = Math.sqrt(query.reduce((sum, value) => sum + value * value, 0));
      if (!Number.isFinite(norm) || norm === 0) return [];
      // A change check can replace the index while the prompt is being embedded.
      if (await this.store.readKnowledgeIndex(agentId) !== index || expired()) return [];
      const best: KnowledgeMatch[] = [];
      for (let row = 0; row < stored.chunks.length; row++) {
        if (expired()) return [];
        let score = 0;
        const offset = row * KNOWLEDGE_DIMENSIONS;
        for (let i = 0; i < KNOWLEDGE_DIMENSIONS; i++) score += query[i] * stored.vectors[offset + i];
        // Insert after equal scores to preserve chunk order, retaining at most five.
        const before = best.findIndex((match) => score > match.score);
        const position = before < 0 ? best.length : before;
        if (position >= 5) continue;
        const { file, text } = stored.chunks[row];
        best.splice(position, 0, { file, text, score });
        if (best.length > 5) best.pop();
      }
      return best;
    }, signal, this.budgetMs);
  }
}
