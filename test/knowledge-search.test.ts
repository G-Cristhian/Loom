import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KnowledgeSearch, KNOWLEDGE_SEARCH_BUDGET_MS } from "../src/knowledge-search.js";
import type { KnowledgeIndex } from "../src/agents/knowledge-index.js";
import { CHUNK_SIZE } from "../src/agents/knowledge-limits.js";
import { KNOWLEDGE_DIMENSIONS, type KnowledgeVectors } from "../src/agents/knowledge-vectors.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { fakeEmbedder } from "./knowledge-embed-fixtures.js";

const row = (x: number, y = 0) => { const vector = new Float32Array(KNOWLEDGE_DIMENSIONS); vector[0] = x; vector[1] = y; return vector; };
const chunks = Array.from({ length: 8 }, (_, index) => ({ id: String(index), file: `folder/${index}.txt`, text: `Chunk ${index}`, index: 0 }));
const index: KnowledgeIndex = { version: 1, folder: "/tmp/fake-docs", updatedAt: "2026-01-01T00:00:00.000Z", files: {}, chunks, truncated: false };
const agent = savedAgent({ knowledgeBase: { folder: index.folder } });
let store: {
  get: ReturnType<typeof vi.fn<() => Promise<typeof agent | undefined>>>;
  readKnowledgeIndex: ReturnType<typeof vi.fn<() => Promise<KnowledgeIndex | undefined>>>;
  knowledgeVectorsReady: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  readKnowledgeVectors: ReturnType<typeof vi.fn<() => Promise<KnowledgeVectors | undefined>>>;
};
let embedder: ReturnType<typeof fakeEmbedder>, search: KnowledgeSearch;
beforeEach(() => {
  const vectors = Float32Array.from([row(-1), row(0, 1), row(1), row(0.5, Math.sqrt(0.75)), row(1), row(0.75, Math.sqrt(0.4375)), row(1), row(0.25, Math.sqrt(0.9375))].flatMap((row) => [...row]));
  store = { get: vi.fn(async () => agent), readKnowledgeIndex: vi.fn(async () => index), knowledgeVectorsReady: vi.fn(async () => true),
    readKnowledgeVectors: vi.fn(async () => ({ chunks, ids: chunks.map((chunk) => chunk.id), vectors })) };
  embedder = fakeEmbedder(); embedder.embed.mockResolvedValue([row(1)]);
  search = new KnowledgeSearch(store, embedder);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("selects the top five, orders ties by chunk order and computes an exact cosine", async () => {
  expect(await search.search("ada", "prompt")).toEqual([2, 4, 6, 5, 3].map((i) => ({ file: chunks[i].file, text: chunks[i].text, score: i === 5 ? 0.75 : i === 3 ? 0.5 : 1 })));
  expect(embedder.embed).toHaveBeenCalledExactlyOnceWith(["prompt"], { priority: true, signal: expect.any(AbortSignal) });
});

it("returns fewer than five chunks, including negative similarities", async () => {
  const few = { ...index, chunks: chunks.slice(0, 2) };
  store.readKnowledgeIndex.mockResolvedValue(few);
  store.readKnowledgeVectors.mockResolvedValue({ chunks: few.chunks, ids: ["0", "1"], vectors: Float32Array.from([...row(-1), ...row(0, 1)]) });
  expect(await search.search("ada", "prompt")).toEqual([
    { file: chunks[1].file, text: chunks[1].text, score: 0 }, { file: chunks[0].file, text: chunks[0].text, score: -1 },
  ]);
});

it("keeps the earlier five when more than five chunks tie", async () => {
  store.readKnowledgeVectors.mockResolvedValue({ chunks, ids: chunks.map((chunk) => chunk.id), vectors: Float32Array.from(chunks.flatMap(() => [...row(1)])) });
  expect((await search.search("ada", "prompt")).map((match) => match.text)).toEqual(chunks.slice(0, 5).map((chunk) => chunk.text));
});

it.each(["missing agent", "no folder", "no index", "empty index", "wrong folder", "vectors not ready", "no decoded vectors", "unavailable", "empty prompt", "aborted"])("skips %s without embedding", async (reason) => {
  if (reason === "missing agent") store.get.mockResolvedValue(undefined);
  if (reason === "no folder") store.get.mockResolvedValue(savedAgent());
  if (reason === "no index") store.readKnowledgeIndex.mockResolvedValue(undefined);
  if (reason === "empty index") store.readKnowledgeIndex.mockResolvedValue({ ...index, chunks: [] });
  if (reason === "wrong folder") store.readKnowledgeIndex.mockResolvedValue({ ...index, folder: "/tmp/elsewhere" });
  if (reason === "vectors not ready") store.knowledgeVectorsReady.mockResolvedValue(false);
  if (reason === "no decoded vectors") store.readKnowledgeVectors.mockResolvedValue(undefined);
  if (reason === "unavailable") embedder.unavailable = true;
  const controller = new AbortController(); if (reason === "aborted") controller.abort();
  expect(await search.search("ada", reason === "empty prompt" ? " \n\t " : "prompt", controller.signal)).toEqual([]);
  expect(embedder.embed).not.toHaveBeenCalled();
  if (!["no decoded vectors"].includes(reason)) expect(store.readKnowledgeVectors).not.toHaveBeenCalled();
});

it("bounds and trims the prompt before sending it to the worker", async () => {
  await search.search("ada", "  " + "x".repeat(CHUNK_SIZE * 10) + "  ");
  expect(embedder.embed.mock.calls[0][0]).toEqual(["x".repeat(CHUNK_SIZE * 4)]);
});

it.each([0, NaN, Infinity])("skips a query with invalid norm (%s)", async (value) => {
  embedder.embed.mockResolvedValue([row(value)]);
  expect(await search.search("ada", "prompt")).toEqual([]);
});

it.each(["get", "readKnowledgeIndex", "knowledgeVectorsReady", "readKnowledgeVectors", "embed"] as const)("silently ignores errors from %s", async (method) => {
  (method === "embed" ? embedder.embed : store[method]).mockRejectedValueOnce(new Error("fake failure"));
  expect(await search.search("ada", "prompt")).toEqual([]);
});

it("times out a hanging embed, aborts it and allows the next search", async () => {
  vi.useFakeTimers();
  const hanging = deferred<Float32Array[]>(); embedder.embed.mockReturnValueOnce(hanging.promise);
  const result = search.search("ada", "prompt"), settled = vi.fn(); void result.then(settled);
  await vi.advanceTimersByTimeAsync(0);
  const signal = embedder.embed.mock.calls[0][1]!.signal!;
  await vi.advanceTimersByTimeAsync(KNOWLEDGE_SEARCH_BUDGET_MS - 1);
  expect(settled).not.toHaveBeenCalled(); expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual([]); expect(signal.aborted).toBe(true);
  expect(await search.search("ada", "next")).toHaveLength(5);
  hanging.resolve([row(1)]); await Promise.resolve();
  expect(settled).toHaveBeenCalledExactlyOnceWith([]);
  expect(embedder.close).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
});

it("uses one injectable budget for vector reading and embedding together", async () => {
  vi.useFakeTimers(); search = new KnowledgeSearch(store, embedder, 100);
  const read = deferred<KnowledgeVectors | undefined>(), vectors = await store.readKnowledgeVectors();
  store.readKnowledgeVectors.mockReturnValueOnce(read.promise);
  embedder.embed.mockReturnValueOnce(new Promise(() => {}));
  const result = search.search("ada", "prompt");
  await vi.advanceTimersByTimeAsync(80); expect(embedder.embed).not.toHaveBeenCalled(); read.resolve(vectors);
  await vi.advanceTimersByTimeAsync(19); expect(embedder.embed).toHaveBeenCalledOnce();
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1); expect(await result).toEqual([]);
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it("does not start embedding after a vector read outlives the budget", async () => {
  vi.useFakeTimers();
  const read = deferred<KnowledgeVectors | undefined>(), vectors = await store.readKnowledgeVectors();
  store.readKnowledgeVectors.mockReturnValueOnce(read.promise);
  const result = search.search("ada", "prompt");
  await vi.advanceTimersByTimeAsync(KNOWLEDGE_SEARCH_BUDGET_MS); expect(await result).toEqual([]);
  read.resolve(vectors); await vi.advanceTimersByTimeAsync(0); expect(embedder.embed).not.toHaveBeenCalled();
});

it("counts scoring against the budget even before the timer can run", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const vectors = (await store.readKnowledgeVectors())!;
  store.readKnowledgeVectors.mockResolvedValue({ ...vectors, get chunks() {
    // The first access verifies the snapshot, the second begins scoring.
    if (embedder.embed.mock.calls.length) now.mockReturnValue(KNOWLEDGE_SEARCH_BUDGET_MS);
    return chunks;
  } });
  expect(await search.search("ada", "prompt")).toEqual([]);
  expect(embedder.embed).toHaveBeenCalledOnce();
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it.each(["read", "embed"])("external cancellation promptly skips a hanging %s", async (phase) => {
  const controller = new AbortController();
  if (phase === "read") store.readKnowledgeVectors.mockReturnValueOnce(new Promise(() => {}));
  else embedder.embed.mockReturnValueOnce(new Promise(() => {}));
  const result = search.search("ada", "prompt", controller.signal);
  await vi.waitFor(() => expect(phase === "read" ? store.readKnowledgeVectors : embedder.embed).toHaveBeenCalledOnce());
  controller.abort(); expect(await result).toEqual([]);
  if (phase === "embed") expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it("drops results if the index changed during embedding", async () => {
  embedder.embed.mockImplementationOnce(async () => {
    store.readKnowledgeIndex.mockResolvedValue({ ...index, chunks: [] }); return [row(1)];
  });
  expect(await search.search("ada", "prompt")).toEqual([]);
});
