import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { KnowledgeJobs, type KnowledgeWorker } from "../src/knowledge-jobs.js";
import { buildKnowledgeIndex } from "../src/knowledge-index.js";
import { deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import { fakeEmbedder, fakeVector } from "./knowledge-embed-fixtures.js";

let root: string, folder: string, store: AgentFileStore, jobs: KnowledgeJobs, embedder: ReturnType<typeof fakeEmbedder>;
const emit = vi.fn();
const worker = vi.fn<KnowledgeWorker>((work, progress) => ({
  result: buildKnowledgeIndex(work.folder, work.previous, { force: work.force, listing: work.listing, progress }), cancel: vi.fn(),
}));
beforeEach(async () => {
  emit.mockClear(); worker.mockClear();
  root = await fs.mkdtemp(join(tmpdir(), "loom-embedding-jobs-")); folder = join(root, "docs"); await fs.mkdir(folder);
  await fs.writeFile(join(folder, "note.txt"), "A fictional paper dragon.");
  store = new AgentFileStore(root, fakeKeychain(), root); await store.initialize(); await store.save(draft());
  await store.setKnowledgeBase("ada", folder); embedder = fakeEmbedder(); jobs = new KnowledgeJobs(store, embedder, emit, worker);
});
afterEach(async () => { vi.restoreAllMocks(); await jobs.close(); await fs.rm(root, { recursive: true, force: true }); });
const indexed = (id = "ada") => vi.waitFor(async () => expect((await jobs.status(id)).state).toBe("indexed"));
async function seed() { await jobs.check("ada"); await indexed(); emit.mockClear(); worker.mockClear(); embedder.embed.mockClear(); }
const directory = () => join(root, "agents", "ada", "knowledge");

it("reuses every unchanged row and embeds only new chunks in changed files", async () => {
  await fs.writeFile(join(folder, "stable.txt"), "An unchanged imaginary boat."); await seed();
  const old = await store.readKnowledgeVectors("ada");
  expect((await jobs.check("ada")).state).toBe("indexed"); expect(worker).not.toHaveBeenCalled(); expect(embedder.embed).not.toHaveBeenCalled();
  await fs.writeFile(join(folder, "note.txt"), "The paper dragon sails away.");
  await fs.writeFile(join(folder, "duplicate.txt"), "An unchanged imaginary boat.");
  await jobs.check("ada"); await indexed();
  expect(embedder.embed).toHaveBeenCalledExactlyOnceWith(["The paper dragon sails away."]);
  const next = (await store.readKnowledgeVectors("ada"))!;
  expect(next.ids).toEqual(next.chunks.map((chunk) => chunk.id));
  for (const [i, chunk] of next.chunks.entries()) {
    expect(next.vectors.subarray(i * 384, (i + 1) * 384)).toEqual(fakeVector(chunk.text));
  }
  expect(next.ids).toContain(old!.ids[1]);
  embedder.embed.mockClear(); await jobs.check("ada", true); await indexed();
  expect(embedder.embed).not.toHaveBeenCalled(); expect(worker).toHaveBeenCalledTimes(2);
});
it.each(["missing", "model", "ids", "binary"])("embeds only, with no chunk worker, when vectors are %s", async (kind) => {
  await seed();
  if (kind === "missing") await fs.rm(join(directory(), "vectors.json"));
  else if (kind === "binary") await fs.writeFile(join(directory(), "vectors.bin"), "bad");
  else {
    const path = join(directory(), "vectors.json"), data = JSON.parse(await fs.readFile(path, "utf8"));
    await fs.writeFile(path, JSON.stringify({ ...data, ...(kind === "model" ? { model: "another-model" } : { ids: [] }) }));
  }
  expect((await jobs.status("ada")).state).toBe("chunked");
  const write = vi.spyOn(store, "writeKnowledgeIndex");
  expect(await jobs.check("ada")).toMatchObject({ state: "indexing", phase: "embedding", done: 0, total: 1 });
  await indexed(); expect(worker).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  expect(embedder.embed).toHaveBeenCalledExactlyOnceWith(["A fictional paper dragon."]);
});
it("batches 70 chunks into 32, 32 and 6 and reports reading, model and embedding progress", async () => {
  for (let i = 1; i < 70; i++) await fs.writeFile(join(folder, `note-${i}.txt`), `Fictional document number ${i}.`);
  let time = 1000; vi.spyOn(Date, "now").mockImplementation(() => time += 250);
  embedder.embed.mockImplementation(async (texts) => {
    if (embedder.embed.mock.calls.length === 1) { embedder.signal("model"); embedder.signal("embedding"); }
    return texts.map(fakeVector);
  });
  await jobs.check("ada"); await indexed();
  expect(embedder.embed.mock.calls.map(([texts]) => texts.length)).toEqual([32, 32, 6]);
  const events = emit.mock.calls.map(([event]) => event);
  expect(events[0]).toMatchObject({ state: "indexing", phase: "reading", done: 0, total: 70 });
  expect(events).toContainEqual({ agentId: "ada", state: "indexing", phase: "model", done: 0, total: 70 });
  expect(events.filter((event) => event.phase === "embedding").map((event) => event.done)).toEqual([0, 0, 32, 64, 70]);
  expect(events.at(-1)).toMatchObject({ state: "indexed", chunks: 70 });
});
it("throttles embedding ticks while retaining the latest status", async () => {
  for (let i = 1; i < 65; i++) await fs.writeFile(join(folder, `note-${i}.txt`), `Fictional document ${i}.`);
  vi.spyOn(Date, "now").mockReturnValue(1000);
  const pending = deferred<Float32Array[]>();
  embedder.embed.mockImplementation(async (texts) => embedder.embed.mock.calls.length === 3 ? pending.promise : texts.map(fakeVector));
  await jobs.check("ada"); await vi.waitFor(() => expect(embedder.embed).toHaveBeenCalledTimes(3));
  expect(await jobs.status("ada")).toEqual({ state: "indexing", phase: "embedding", done: 64, total: 65 });
  expect(emit.mock.calls.filter(([event]) => event.phase === "embedding")).toHaveLength(1);
  pending.resolve(embedder.embed.mock.calls[2][0].map(fakeVector)); await indexed();
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ state: "indexed" }));
});
it.each([false, true])("does not apply the chunk watchdog to slow model or embedding phases (embed-only: %s)", async (embedOnly) => {
  await jobs.close();
  if (embedOnly) await store.writeKnowledgeIndex("ada", await buildKnowledgeIndex(folder), () => true);
  jobs = new KnowledgeJobs(store, embedder, emit, worker, 10_000);
  const pending = deferred<Float32Array[]>();
  embedder.embed.mockImplementationOnce(() => { embedder.signal("model"); return pending.promise; });
  vi.useFakeTimers();
  try {
    await jobs.check("ada"); await vi.waitFor(() => expect(embedder.embed).toHaveBeenCalledOnce());
    for (const phase of ["model", "embedding"] as const) {
      embedder.signal(phase);
      await vi.advanceTimersByTimeAsync(120_001);
      expect(await jobs.status("ada")).toMatchObject({ state: "indexing", phase });
    }
  } finally { vi.useRealTimers(); }
  expect(worker).toHaveBeenCalledTimes(embedOnly ? 0 : 1);
  pending.resolve([fakeVector("A fictional paper dragon.")]); await indexed();
  expect(emit.mock.calls.some(([event]) => event.state === "failed" || event.embedError)).toBe(false);
});

it.each(["cancel", "delete"])("releases the job queue promptly after %s while an embedding never settles", async (action) => {
  const pending = deferred<Float32Array[]>(); embedder.embed.mockReturnValueOnce(pending.promise);
  await jobs.check("ada"); await vi.waitFor(() => expect(embedder.embed).toHaveBeenCalledOnce());
  await store.save(draft("Bea")); await store.setKnowledgeBase("bea", folder);
  if (action === "delete") await store.delete("ada"); else jobs.cancel("ada");
  await indexed("bea");
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  expect(emit.mock.calls.some(([event]) => event.agentId === "ada" && event.state === "indexed")).toBe(false);
  expect(embedder.close).not.toHaveBeenCalled();
  await jobs.close();
  pending.resolve([fakeVector("A fictional paper dragon.")]);
  await Promise.resolve();
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
});

it.each(["cancel", "remove", "delete"])("drops an in-flight embedding after %s and never recreates knowledge", async (action) => {
  for (let i = 1; i < 40; i++) await fs.writeFile(join(folder, `${i}.txt`), `Fictional document ${i}.`);
  const pending = deferred<Float32Array[]>(); embedder.embed.mockReturnValueOnce(pending.promise);
  const write = vi.spyOn(store, "writeKnowledgeVectors");
  await jobs.check("ada"); await vi.waitFor(() => expect(embedder.embed).toHaveBeenCalledOnce());
  if (action === "remove") await store.setKnowledgeBase("ada", null);
  else if (action === "delete") await store.delete("ada");
  else { jobs.cancel("ada"); await fs.rm(directory(), { recursive: true }); }
  pending.resolve(embedder.embed.mock.calls[0][0].map(fakeVector)); await jobs.close();
  expect(write).not.toHaveBeenCalled(); expect(embedder.embed).toHaveBeenCalledOnce(); expect(embedder.close).not.toHaveBeenCalled();
  expect(emit.mock.calls.some(([event]) => event.state === "indexed")).toBe(false);
  await expect(fs.stat(directory())).rejects.toMatchObject({ code: "ENOENT" });
});
it.each(["remove", "delete"])("guards a delayed vector write after %s", async (action) => {
  const release = deferred(); const original = store.writeKnowledgeVectors.bind(store);
  const write = vi.spyOn(store, "writeKnowledgeVectors").mockImplementation(async (...args) => { await release.promise; return original(...args); });
  await jobs.check("ada"); await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  if (action === "remove") await store.setKnowledgeBase("ada", null); else await store.delete("ada");
  release.resolve(); await jobs.close();
  await expect(fs.stat(directory())).rejects.toMatchObject({ code: "ENOENT" });
});
it("keeps chunks on failure, shows the error and recovers with an embed-only Reindex", async () => {
  embedder.embed.mockRejectedValueOnce(new Error("offline fake download"));
  await jobs.check("ada");
  await vi.waitFor(async () => expect(await jobs.status("ada")).toMatchObject({ state: "chunked", embedError: true, chunks: 1 }));
  expect(await store.readKnowledgeIndex("ada")).toBeDefined(); expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ state: "chunked", embedError: true }));
  expect(await jobs.check("ada", true)).toMatchObject({ state: "indexing", phase: "embedding" }); await indexed();
  expect(worker).toHaveBeenCalledOnce(); expect(embedder.embed).toHaveBeenCalledTimes(2);
  expect(await jobs.status("ada")).not.toHaveProperty("embedError");
});
it("shows the error for every observed agent after worker death, including agents with saved vectors", async () => {
  await seed(); await store.save(draft("Bea")); await store.setKnowledgeBase("bea", folder); await indexed("bea");
  emit.mockClear(); embedder.embed.mockClear(); embedder.signal("unavailable");
  for (const agentId of ["ada", "bea"]) {
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(expect.objectContaining({ agentId, state: "chunked", embedError: true })));
    expect(await jobs.status(agentId)).toMatchObject({ state: "chunked", embedError: true });
    expect(await jobs.check(agentId)).toMatchObject({ state: "chunked", embedError: true });
  }
  await jobs.check("ada", true);
  await vi.waitFor(async () => expect(await jobs.status("ada")).toMatchObject({ state: "chunked", embedError: true }));
  expect(embedder.embed).not.toHaveBeenCalled(); expect(embedder.close).not.toHaveBeenCalled();
});
it("drops old embeddings on folder change and restore while keeping the shared embedder alive", async () => {
  const version = (await store.versions("ada")).versions[0];
  const pending = deferred<Float32Array[]>(); embedder.embed.mockReturnValueOnce(pending.promise);
  await jobs.check("ada"); await vi.waitFor(() => expect(embedder.embed).toHaveBeenCalledOnce());
  const other = join(root, "books"); await fs.mkdir(other); await fs.writeFile(join(other, "book.txt"), "A fictional book.");
  await store.setKnowledgeBase("ada", other); pending.resolve([fakeVector("A fictional paper dragon.")]); await indexed();
  expect((await store.readKnowledgeVectors("ada"))!.chunks.map((chunk) => chunk.text)).toEqual(["A fictional book."]);
  await store.restore("ada", version.file); await indexed();
  expect((await store.readKnowledgeVectors("ada"))!.chunks.map((chunk) => chunk.text)).toEqual(["A fictional paper dragon."]);
  expect(embedder.close).not.toHaveBeenCalled();
});
it("indexes an empty folder without loading the model", async () => {
  await fs.rm(join(folder, "note.txt")); await jobs.check("ada"); await indexed();
  expect(embedder.embed).not.toHaveBeenCalled(); expect(await store.readKnowledgeVectors("ada")).toMatchObject({ chunks: [], ids: [] });
});
it("does not publish Indexed if the worker dies while the vector write is queued", async () => {
  const original = store.writeKnowledgeVectors.bind(store);
  vi.spyOn(store, "writeKnowledgeVectors").mockImplementationOnce(async (...args) => {
    embedder.signal("unavailable"); return original(...args);
  });
  await jobs.check("ada");
  await vi.waitFor(async () => expect(await jobs.status("ada")).toMatchObject({ state: "chunked", embedError: true }));
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  expect(emit.mock.calls.some(([event]) => event.state === "indexed")).toBe(false);
});
