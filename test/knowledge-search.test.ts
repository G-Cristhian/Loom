import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  KnowledgeSearch,
  KNOWLEDGE_SEARCH_BUDGET_MS,
  withKnowledgeSearchBudget,
} from "../src/knowledge-search.js";
import type { KnowledgeIndex } from "../src/agents/knowledge-index.js";
import { CHUNK_SIZE } from "../src/agents/knowledge-limits.js";
import { KNOWLEDGE_DIMENSIONS, type KnowledgeVectors } from "../src/agents/knowledge-vectors.js";
import { deferred } from "./agent-fixtures.js";
import { fakeEmbedder } from "./knowledge-embed-fixtures.js";

const row = (x: number, y = 0) => {
  const vector = new Float32Array(KNOWLEDGE_DIMENSIONS);
  vector[0] = x;
  vector[1] = y;
  return vector;
};
const chunks = Array.from({ length: 8 }, (_, index) => ({
  id: String(index),
  file: `folder/${index}.txt`,
  text: `Chunk ${index}`,
  index: 0,
}));
const index: KnowledgeIndex = {
  version: 1,
  folder: "/tmp/fake-docs",
  updatedAt: "2026-01-01T00:00:00.000Z",
  files: {},
  chunks,
  truncated: false,
};
let store: {
  readKnowledgeIndex: ReturnType<typeof vi.fn<() => Promise<KnowledgeIndex | undefined>>>;
  readKnowledgeVectors: ReturnType<typeof vi.fn<() => Promise<KnowledgeVectors | undefined>>>;
};
let embedder: ReturnType<typeof fakeEmbedder>, search: KnowledgeSearch;
beforeEach(() => {
  const vectors = Float32Array.from(
    [
      row(-1),
      row(0, 1),
      row(1),
      row(0.5, Math.sqrt(0.75)),
      row(1),
      row(0.75, Math.sqrt(0.4375)),
      row(1),
      row(0.25, Math.sqrt(0.9375)),
    ].flatMap((row) => [...row]),
  );
  store = {
    readKnowledgeIndex: vi.fn(async () => index),
    readKnowledgeVectors: vi.fn(async () => ({
      chunks,
      ids: chunks.map((chunk) => chunk.id),
      vectors,
    })),
  };
  embedder = fakeEmbedder();
  embedder.embed.mockResolvedValue([row(1)]);
  search = new KnowledgeSearch(store, embedder);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("selects the top five, orders ties by chunk order and computes an exact cosine", async () => {
  expect(await search.search("ada", "prompt")).toEqual(
    [2, 4, 6, 5, 3].map((i) => ({
      file: chunks[i].file,
      text: chunks[i].text,
      score: i === 5 ? 0.75 : i === 3 ? 0.5 : 1,
    })),
  );
  expect(embedder.embed).toHaveBeenCalledExactlyOnceWith(["prompt"], {
    priority: true,
    signal: undefined,
  });
});

it("returns fewer than five chunks, including negative similarities", async () => {
  const few = { ...index, chunks: chunks.slice(0, 2) };
  store.readKnowledgeIndex.mockResolvedValue(few);
  store.readKnowledgeVectors.mockResolvedValue({
    chunks: few.chunks,
    ids: ["0", "1"],
    vectors: Float32Array.from([...row(-1), ...row(0, 1)]),
  });
  expect(await search.search("ada", "prompt")).toEqual([
    { file: chunks[1].file, text: chunks[1].text, score: 0 },
    { file: chunks[0].file, text: chunks[0].text, score: -1 },
  ]);
});

it("keeps the earlier five when more than five chunks tie", async () => {
  store.readKnowledgeVectors.mockResolvedValue({
    chunks,
    ids: chunks.map((chunk) => chunk.id),
    vectors: Float32Array.from(chunks.flatMap(() => [...row(1)])),
  });
  expect((await search.search("ada", "prompt")).map((match) => match.text)).toEqual(
    chunks.slice(0, 5).map((chunk) => chunk.text),
  );
});

it.each([
  "missing agent",
  "no folder",
  "no index",
  "empty index",
  "wrong folder",
  "vectors not ready",
  "no decoded vectors",
  "unavailable",
  "empty prompt",
  "aborted",
])("skips %s without embedding", async (reason) => {
  if (
    [
      "missing agent",
      "no folder",
      "no index",
      "wrong folder",
      "vectors not ready",
      "no decoded vectors",
    ].includes(reason)
  ) {
    store.readKnowledgeVectors.mockResolvedValue(undefined);
  }
  if (reason === "empty index")
    store.readKnowledgeVectors.mockResolvedValue({
      chunks: [],
      ids: [],
      vectors: new Float32Array(),
    });
  if (reason === "unavailable") embedder.unavailable = true;
  const controller = new AbortController();
  if (reason === "aborted") controller.abort();
  expect(
    await search.search("ada", reason === "empty prompt" ? " \n\t " : "prompt", controller.signal),
  ).toEqual([]);
  expect(embedder.embed).not.toHaveBeenCalled();
  if (["empty prompt", "aborted"].includes(reason))
    expect(store.readKnowledgeVectors).not.toHaveBeenCalled();
});

it("bounds and trims the prompt before sending it to the worker", async () => {
  await search.search("ada", "  " + "x".repeat(CHUNK_SIZE * 10) + "  ");
  expect(embedder.embed.mock.calls[0][0]).toEqual(["x".repeat(CHUNK_SIZE * 4)]);
});

it.each([0, NaN, Infinity])("skips a query with invalid norm (%s)", async (value) => {
  embedder.embed.mockResolvedValue([row(value)]);
  expect(await search.search("ada", "prompt")).toEqual([]);
});

it.each(["readKnowledgeIndex", "readKnowledgeVectors", "embed"] as const)(
  "reports errors from %s to the session boundary",
  async (method) => {
    (method === "embed" ? embedder.embed : store[method]).mockRejectedValueOnce(
      new Error("fake failure"),
    );
    await expect(search.search("ada", "prompt")).rejects.toThrow("fake failure");
  },
);

it("times out a hanging embed, aborts it and allows the next search", async () => {
  vi.useFakeTimers();
  const hanging = deferred<Float32Array[]>();
  embedder.embed.mockReturnValueOnce(hanging.promise);
  const result = withKnowledgeSearchBudget((signal) => search.search("ada", "prompt", signal)),
    settled = vi.fn();
  void result.then(settled);
  await vi.advanceTimersByTimeAsync(0);
  const signal = embedder.embed.mock.calls[0][1]!.signal!;
  await vi.advanceTimersByTimeAsync(KNOWLEDGE_SEARCH_BUDGET_MS - 1);
  expect(settled).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual([]);
  expect(signal.aborted).toBe(true);
  expect(await search.search("ada", "next")).toHaveLength(5);
  hanging.resolve([row(1)]);
  await Promise.resolve();
  expect(settled).toHaveBeenCalledExactlyOnceWith([]);
  expect(embedder.close).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("uses one injectable budget for vector reading and embedding together", async () => {
  vi.useFakeTimers();
  const read = deferred<KnowledgeVectors | undefined>(),
    vectors = await store.readKnowledgeVectors();
  store.readKnowledgeVectors.mockReturnValueOnce(read.promise);
  embedder.embed.mockReturnValueOnce(new Promise(() => {}));
  const result = withKnowledgeSearchBudget(
    (signal) => search.search("ada", "prompt", signal),
    undefined,
    100,
  );
  await vi.advanceTimersByTimeAsync(80);
  expect(embedder.embed).not.toHaveBeenCalled();
  read.resolve(vectors);
  await vi.advanceTimersByTimeAsync(19);
  expect(embedder.embed).toHaveBeenCalledOnce();
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toEqual([]);
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it("does not start embedding after a vector read outlives the budget", async () => {
  vi.useFakeTimers();
  const read = deferred<KnowledgeVectors | undefined>(),
    vectors = await store.readKnowledgeVectors();
  store.readKnowledgeVectors.mockReturnValueOnce(read.promise);
  const result = withKnowledgeSearchBudget((signal) => search.search("ada", "prompt", signal));
  await vi.advanceTimersByTimeAsync(KNOWLEDGE_SEARCH_BUDGET_MS);
  expect(await result).toEqual([]);
  read.resolve(vectors);
  await vi.advanceTimersByTimeAsync(0);
  expect(embedder.embed).not.toHaveBeenCalled();
});

it("counts scoring against the budget even before the timer can run", async () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const vectors = (await store.readKnowledgeVectors())!;
  store.readKnowledgeVectors.mockResolvedValue({
    ...vectors,
    get chunks() {
      if (embedder.embed.mock.calls.length) now.mockReturnValue(KNOWLEDGE_SEARCH_BUDGET_MS);
      return chunks;
    },
  });
  expect(
    await withKnowledgeSearchBudget((signal) => search.search("ada", "prompt", signal)),
  ).toEqual([]);
  expect(embedder.embed).toHaveBeenCalledOnce();
  expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it.each(["read", "embed"])("external cancellation promptly skips a hanging %s", async (phase) => {
  const controller = new AbortController();
  if (phase === "read") store.readKnowledgeVectors.mockReturnValueOnce(new Promise(() => {}));
  else embedder.embed.mockReturnValueOnce(new Promise(() => {}));
  const result = withKnowledgeSearchBudget(
    (signal) => search.search("ada", "prompt", signal),
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(phase === "read" ? store.readKnowledgeVectors : embedder.embed).toHaveBeenCalledOnce(),
  );
  controller.abort();
  expect(await result).toEqual([]);
  if (phase === "embed") expect(embedder.embed.mock.calls[0][1]!.signal!.aborted).toBe(true);
});

it("drops results if the index changed during embedding", async () => {
  embedder.embed.mockImplementationOnce(async () => {
    store.readKnowledgeIndex.mockResolvedValue({ ...index, chunks: [] });
    return [row(1)];
  });
  expect(await search.search("ada", "prompt")).toEqual([]);
});

it("keeps only the best occurrence of duplicate text, breaking ties by chunk order", async () => {
  const unique = chunks.map((chunk, i) => ({
    ...chunk,
    text: [0, 2, 4, 6].includes(i) ? "Repeated passage" : chunk.text,
  }));
  store.readKnowledgeIndex.mockResolvedValue({ ...index, chunks: unique });
  const stored = (await store.readKnowledgeVectors())!;
  store.readKnowledgeVectors.mockResolvedValue({ ...stored, chunks: unique });
  expect((await search.search("ada", "prompt")).map((match) => match.file)).toEqual(
    [2, 5, 3, 7, 1].map((i) => chunks[i].file),
  );
});

it("accepts refreshed index metadata when the chunk snapshot is unchanged", async () => {
  store.readKnowledgeIndex.mockResolvedValue({ ...index, updatedAt: "2026-12-21T00:00:00.000Z" });
  expect(await search.search("ada", "prompt")).toHaveLength(5);
  expect(store.readKnowledgeVectors).toHaveBeenCalledOnce();
  expect(store.readKnowledgeIndex).toHaveBeenCalledOnce();
});

it("respects cancellation after a pending vector read without installing a budget timer", async () => {
  vi.useFakeTimers();
  const controller = new AbortController(),
    read = deferred<KnowledgeVectors | undefined>();
  const stored = await store.readKnowledgeVectors();
  store.readKnowledgeVectors.mockReturnValueOnce(read.promise);
  const result = search.search("ada", "prompt", controller.signal);
  expect(vi.getTimerCount()).toBe(0);
  controller.abort();
  read.resolve(stored);
  expect(await result).toEqual([]);
  expect(embedder.embed).not.toHaveBeenCalled();
});

it("uses the configured budget when deciding whether the embedder is too busy", async () => {
  search = new KnowledgeSearch(store, embedder, { budgetMs: 100 });
  embedder.busyMs.mockReturnValue(100);
  expect(await search.search("ada", "prompt")).toEqual([]);
  expect(embedder.embed).not.toHaveBeenCalled();
  embedder.busyMs.mockReturnValue(99);
  expect(await search.search("ada", "prompt")).toHaveLength(5);
});
