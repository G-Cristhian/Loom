import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { KnowledgeJobs, type KnowledgeWork, type KnowledgeWorker } from "../src/knowledge-jobs.js";
import { fakeEmbedder } from "./knowledge-embed-fixtures.js";
import { buildKnowledgeIndex } from "../src/knowledge-index.js";
import type { KnowledgeIndex } from "../src/agents/knowledge-index.js";
import { deferred, draft, fakeKeychain } from "./agent-fixtures.js";
let root: string, folder: string, store: AgentFileStore, jobs: KnowledgeJobs;
const calls: {
  work: KnowledgeWork;
  progress: (done: number, total: number) => void;
  result: ReturnType<typeof deferred<KnowledgeIndex>>;
  cancel: ReturnType<typeof vi.fn>;
}[] = [];
const emit = vi.fn();
const worker = vi.fn<KnowledgeWorker>((work, progress) => {
  const result = deferred<KnowledgeIndex>();
  const cancel = vi.fn(() => result.reject(new Error("cancelled")));
  calls.push({ work, progress, result, cancel });
  return { result: result.promise, cancel };
});
beforeEach(async () => {
  calls.length = 0;
  worker.mockClear();
  emit.mockClear();
  root = await fs.mkdtemp(join(tmpdir(), "loom-jobs-"));
  folder = join(root, "docs");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "note.txt"), "A pretend paper dragon sails home.");
  store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
  await store.setKnowledgeBase("ada", folder);
  jobs = new KnowledgeJobs(store, fakeEmbedder(), emit, worker);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await jobs.close();
  await fs.rm(root, { recursive: true, force: true });
});
const started = (count = 1) => vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(count));
async function finish(n = 0) {
  const { work, result } = calls[n];
  result.resolve(
    await buildKnowledgeIndex(work.folder, work.previous, {
      force: work.force,
      listing: work.listing,
    }),
  );
}
const chunked = (id = "ada") =>
  vi.waitFor(async () => expect((await jobs.status(id)).state).toBe("indexed"));

it("checks metadata, skips an unchanged index and forces a full reindex on request", async () => {
  expect(await jobs.status("ada")).toEqual({ state: "notIndexed" });
  expect(await jobs.check("ada")).toEqual({
    state: "indexing",
    phase: "reading",
    done: 0,
    total: 1,
  });
  await started();
  await finish();
  await chunked();
  expect(await jobs.check("ada")).toMatchObject({ state: "indexed", files: 1, chunks: 1 });
  expect(worker).toHaveBeenCalledOnce();
  await jobs.check("ada", true);
  await started(2);
  expect(calls[1].work.force).toBe(true);
  await finish(1);
  await chunked();
  await fs.writeFile(join(folder, "note.txt"), "The pretend dragon changes its route.");
  await jobs.check("ada");
  await started(3);
  await finish(2);
  await chunked();
});
it("coalesces repeated requests into one rerun and never overlaps jobs for an agent", async () => {
  await jobs.check("ada");
  await started();
  await Promise.all([jobs.check("ada", true), jobs.check("ada"), jobs.check("ada", true)]);
  expect(worker).toHaveBeenCalledOnce();
  await finish();
  await started(2);
  expect(calls[1].work.force).toBe(true);
  expect(calls[0].cancel).toHaveBeenCalledOnce();
  await finish(1);
  await chunked();
  expect(worker).toHaveBeenCalledTimes(2);
});
it("checks again after an ordinary request during extraction, but skips an unchanged rerun", async () => {
  await jobs.check("ada");
  await started();
  await jobs.check("ada");
  await finish();
  await chunked();
  await jobs.close();
  expect(worker).toHaveBeenCalledOnce();
});
it("queues different agents one after another", async () => {
  await store.save(draft("Bea"));
  await store.setKnowledgeBase("bea", folder);
  await started();
  await jobs.check("ada");
  expect(worker).toHaveBeenCalledOnce();
  await finish();
  await started(2);
  await finish(1);
  await chunked("ada");
  await chunked("bea");
});
it.each(["remove", "delete"])(
  "cancels on %s, drops reruns and never recreates the knowledge directory",
  async (action) => {
    await jobs.check("ada");
    await started();
    await jobs.check("ada", true);
    const late = await buildKnowledgeIndex(folder);
    if (action === "remove") await store.setKnowledgeBase("ada", null);
    else await store.delete("ada");
    expect(calls[0].cancel).toHaveBeenCalled();
    calls[0].result.resolve(late);
    await jobs.close();
    expect(worker).toHaveBeenCalledOnce();
    expect(await jobs.status("ada")).toEqual({ state: "none" });
    await expect(fs.stat(join(root, "agents", "ada", "knowledge"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    if (action === "delete")
      await expect(fs.stat(join(root, "agents", "ada"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);
it("cancels a queued agent before a worker is created", async () => {
  await jobs.check("ada");
  await started();
  await store.save(draft("Bea"));
  await store.setKnowledgeBase("bea", folder);
  await jobs.check("bea");
  await store.delete("bea");
  await finish();
  await chunked();
  await jobs.close();
  expect(worker).toHaveBeenCalledOnce();
  await expect(fs.stat(join(root, "agents", "bea"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("starts fresh on folder change and on restoring a version with another folder", async () => {
  const oldVersion = (await store.versions("ada")).versions[0];
  await jobs.check("ada");
  await started();
  const other = join(root, "books");
  await fs.mkdir(other);
  await fs.writeFile(join(other, "other.md"), "A fictional clock sings.");
  await store.setKnowledgeBase("ada", other);
  await started(2);
  expect(calls[0].cancel).toHaveBeenCalled();
  expect(calls[1].work).toMatchObject({ folder: other, previous: undefined });
  await finish(1);
  await chunked();
  expect((await store.readKnowledgeIndex("ada"))?.folder).toBe(other);
  await store.restore("ada", oldVersion.file);
  await started(3);
  expect(calls[2].work.previous).toBeUndefined();
  await finish(2);
  await chunked();
  expect((await store.readKnowledgeIndex("ada"))?.folder).toBe(folder);
});
it("invalidates an in-flight metadata check when the folder is removed", async () => {
  const pending = deferred<KnowledgeIndex | undefined>();
  vi.spyOn(store, "readKnowledgeIndex").mockReturnValueOnce(pending.promise);
  const check = jobs.check("ada");
  await vi.waitFor(() => expect(store.readKnowledgeIndex).toHaveBeenCalled());
  await store.setKnowledgeBase("ada", null);
  pending.resolve(undefined);
  expect(await check).toEqual({ state: "none" });
  expect(worker).not.toHaveBeenCalled();
});
it("throttles progress while status stays current and always sends the final event", async () => {
  await jobs.check("ada");
  await started();
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  for (let done = 0; done <= 200; done++) calls[0].progress(done, 200);
  expect(emit.mock.calls.filter(([event]) => event.state === "indexing")).toHaveLength(2);
  expect(await jobs.status("ada")).toEqual({
    state: "indexing",
    phase: "reading",
    done: 200,
    total: 200,
  });
  now.mockReturnValue(1250);
  calls[0].progress(200, 200);
  expect(emit.mock.calls.filter(([event]) => event.state === "indexing")).toHaveLength(3);
  now.mockRestore();
  await finish();
  await chunked();
  expect(emit).toHaveBeenLastCalledWith(
    expect.objectContaining({ agentId: "ada", state: "indexed" }),
  );
});
it.each(["worker", "write"])("reports a whole-run %s failure and allows Retry", async (kind) => {
  await jobs.check("ada");
  await started();
  if (kind === "worker") calls[0].result.reject(new Error("private fake error"));
  else {
    vi.spyOn(store, "writeKnowledgeIndex").mockRejectedValueOnce(new Error("pretend disk full"));
    await finish();
  }
  await vi.waitFor(async () => expect(await jobs.status("ada")).toEqual({ state: "failed" }));
  expect(emit).toHaveBeenLastCalledWith({ agentId: "ada", state: "failed" });
  await jobs.check("ada", true);
  await started(2);
  await finish(1);
  await chunked();
});
it("reports missing folders as a failed run without starting a worker", async () => {
  await fs.rm(folder, { recursive: true });
  expect(await jobs.check("ada")).toEqual({ state: "failed" });
  expect(worker).not.toHaveBeenCalled();
});
it("catches synchronous worker startup failures", async () => {
  worker.mockImplementationOnce(() => {
    throw new Error("pretend unavailable worker");
  });
  await jobs.check("ada");
  await vi.waitFor(async () => expect(await jobs.status("ada")).toEqual({ state: "failed" }));
});

it.each(["remove", "delete"])(
  "rejects a late result at the write gate after %s",
  async (action) => {
    const release = deferred();
    const write = store.writeKnowledgeIndex.bind(store);
    const pending = vi.spyOn(store, "writeKnowledgeIndex").mockImplementation(async (...args) => {
      await release.promise;
      return write(...args);
    });
    await jobs.check("ada");
    await started();
    await finish();
    await vi.waitFor(() => expect(pending).toHaveBeenCalled());
    if (action === "remove") await store.setKnowledgeBase("ada", null);
    else await store.delete("ada");
    release.resolve();
    await jobs.close();
    await expect(fs.stat(join(root, "agents", "ada", "knowledge"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(emit.mock.calls.some(([event]) => event.state === "indexed")).toBe(false);
  },
);

it("lists the folder only once per job and supplies that snapshot to the worker", async () => {
  const list = vi.spyOn(fs, "opendir");
  await jobs.check("ada");
  await started();
  expect(calls[0].work.listing).toMatchObject({ status: "ok", files: [{ path: "note.txt" }] });
  await finish();
  await chunked();
  expect(list.mock.calls.filter(([path]) => path === folder)).toHaveLength(1);
});
it("terminates a stalled worker, marks it failed and starts the next queued job", async () => {
  await jobs.close();
  jobs = new KnowledgeJobs(store, fakeEmbedder(), emit, worker, 1000);
  worker.mockImplementationOnce((work, progress) => {
    const result = deferred<KnowledgeIndex>(),
      cancel = vi.fn();
    calls.push({ work, progress, result, cancel });
    return { result: result.promise, cancel };
  });
  await store.save(draft("Bea"));
  await jobs.check("ada");
  await started();
  await store.setKnowledgeBase("bea", folder);
  vi.useFakeTimers();
  try {
    calls[0].progress(0, 1);
    await vi.advanceTimersByTimeAsync(1001);
  } finally {
    vi.useRealTimers();
  }
  await started(2);
  expect(await jobs.status("ada")).toEqual({ state: "failed" });
  expect(calls[0].cancel).toHaveBeenCalledOnce();
  expect(emit).toHaveBeenCalledWith({ agentId: "ada", state: "failed" });
  await finish(1);
  await chunked("bea");
});
it("resets the stall watchdog on progress, even when the progress event is throttled", async () => {
  await jobs.close();
  jobs = new KnowledgeJobs(store, fakeEmbedder(), emit, worker, 1000);
  await jobs.check("ada");
  await started();
  vi.useFakeTimers();
  try {
    calls[0].progress(0, 1);
    await vi.advanceTimersByTimeAsync(900);
    calls[0].progress(0, 1);
    await vi.advanceTimersByTimeAsync(900);
    expect(calls[0].cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(101);
    expect(calls[0].cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
  expect(await jobs.status("ada")).toEqual({ state: "failed" });
});
it("deleting an agent releases the queue even if its worker never settles", async () => {
  worker.mockImplementationOnce((work, progress) => {
    const result = deferred<KnowledgeIndex>(),
      cancel = vi.fn();
    calls.push({ work, progress, result, cancel });
    return { result: result.promise, cancel };
  });
  await jobs.check("ada");
  await started();
  await store.save(draft("Bea"));
  await store.setKnowledgeBase("bea", folder);
  await store.delete("ada");
  await started(2);
  expect(calls[0].cancel).toHaveBeenCalled();
  expect(await jobs.status("ada")).toEqual({ state: "none" });
  await finish(1);
  await chunked("bea");
  calls[0].result.resolve(await buildKnowledgeIndex(folder));
  await jobs.close();
  await expect(fs.stat(join(root, "agents", "ada"))).rejects.toMatchObject({ code: "ENOENT" });
});
