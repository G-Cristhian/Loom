import type { AgentFileStore } from "./agent-files.js";
import { CHUNK_SIZE, KNOWLEDGE_TOP_K } from "./agents/knowledge-limits.js";
import { KNOWLEDGE_DIMENSIONS } from "./agents/knowledge-vectors.js";
import type { Embedder } from "./knowledge-embed.js";

export const KNOWLEDGE_SEARCH_BUDGET_MS = 3_000;
export interface KnowledgeMatch { file: string; text: string; score: number }

/** Guards search implementations at the session boundary, including injected ones. */
export async function withKnowledgeSearchBudget(
  work: (signal: AbortSignal) => Promise<KnowledgeMatch[]>,
  signal?: AbortSignal, budgetMs = KNOWLEDGE_SEARCH_BUDGET_MS,
): Promise<KnowledgeMatch[]> {
  if (signal?.aborted) return [];
  const controller = new AbortController();
  const deadline = performance.now() + budgetMs;
  let cancel!: () => void;
  const cancelled = new Promise<KnowledgeMatch[]>((resolve) => {
    cancel = () => { controller.abort(); resolve([]); };
  });
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, budgetMs);
  try {
    const matches = await Promise.race([work(controller.signal), cancelled]);
    if (controller.signal.aborted || performance.now() >= deadline) { controller.abort(); return []; }
    return matches;
  } catch { return []; }
  finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}

export class KnowledgeSearch {
  constructor(
    private readonly store: Pick<AgentFileStore, "readKnowledgeIndex" | "readKnowledgeVectors">,
    private readonly embedder: Embedder,
    private readonly options: { budgetMs?: number; check?: (id: string) => unknown } = {},
  ) {}

  check(id: string): unknown { return this.options.check?.(id); }

  async search(agentId: string, prompt: string, signal?: AbortSignal): Promise<KnowledgeMatch[]> {
    try {
      const text = prompt.trim().slice(0, CHUNK_SIZE * 4);
      if (!text || signal?.aborted) return [];
      const stored = await this.store.readKnowledgeVectors(agentId);
      if (!stored?.chunks.length || signal?.aborted || this.embedder.unavailable
        || this.embedder.busyMs() >= (this.options.budgetMs ?? KNOWLEDGE_SEARCH_BUDGET_MS)) return [];
      const [query] = await this.embedder.embed([text], { priority: true, signal });
      if (signal?.aborted) return [];
      const norm = Math.sqrt(query.reduce((sum, value) => sum + value * value, 0));
      if (!Number.isFinite(norm) || norm === 0) return [];
      // A change check can replace the index while the prompt is being embedded.
      if ((await this.store.readKnowledgeIndex(agentId))?.chunks !== stored.chunks || signal?.aborted) return [];
      const best: KnowledgeMatch[] = [];
      for (let row = 0; row < stored.chunks.length; row++) {
        if (row % 1024 === 0 && signal?.aborted) return [];
        let score = 0;
        const offset = row * KNOWLEDGE_DIMENSIONS;
        for (let i = 0; i < KNOWLEDGE_DIMENSIONS; i++) score += query[i] * stored.vectors[offset + i];
        const { file, text } = stored.chunks[row];
        const duplicate = best.findIndex((match) => match.text === text);
        if (duplicate >= 0) {
          if (best[duplicate].score >= score) continue;
          best.splice(duplicate, 1);
        }
        // Insert after equal scores to preserve chunk order, retaining at most five distinct passages.
        const before = best.findIndex((match) => score > match.score);
        const position = before < 0 ? best.length : before;
        if (position >= KNOWLEDGE_TOP_K) continue;
        best.splice(position, 0, { file, text, score });
        if (best.length > KNOWLEDGE_TOP_K) best.pop();
      }
      return best;
    } catch (error) { throw error; }
  }
}
