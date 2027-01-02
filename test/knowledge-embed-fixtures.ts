import { vi } from "vitest";
import type { Embedder, EmbedderState } from "../src/knowledge-embed.js";
import { KNOWLEDGE_DIMENSIONS } from "../src/agents/knowledge-vectors.js";

export function fakeVector(text: string): Float32Array {
  const seed = [...text].reduce((sum, char, i) => sum + char.charCodeAt(0) * (i + 1), 0);
  return Float32Array.from(
    { length: KNOWLEDGE_DIMENSIONS },
    (_, i) => ((seed + i * 17) % 1009) / 1009,
  );
}
export function fakeEmbedder() {
  const listeners = new Set<(state: EmbedderState) => void>();
  return {
    unavailable: false,
    busyMs: vi.fn(() => 0),
    embed: vi.fn<Embedder["embed"]>(async (texts, options) => {
      options?.signal?.throwIfAborted();
      return texts.map(fakeVector);
    }),
    close: vi.fn(async () => {}),
    onState(listener: (state: EmbedderState) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    signal(state: EmbedderState) {
      if (state === "unavailable") this.unavailable = true;
      for (const listener of listeners) listener(state);
    },
  };
}
