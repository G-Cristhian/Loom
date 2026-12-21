import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWorkerEmbedder, type Embedder } from "../src/knowledge-embed.js";
import { KNOWLEDGE_DIMENSIONS } from "../src/agents/knowledge-vectors.js";

const mock = vi.hoisted(() => ({ Worker: vi.fn() }));
vi.mock("node:worker_threads", () => ({ Worker: mock.Worker }));
let worker: EventEmitter & { postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> };
let embedder: Embedder;
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  worker = Object.assign(new EventEmitter(), { postMessage: vi.fn(), terminate: vi.fn(async () => 0) });
  mock.Worker.mockReset().mockImplementation(function () { return worker; });
  embedder = createWorkerEmbedder("/tmp/loom-fake-models");
});
afterEach(async () => { await embedder.close(); vi.restoreAllMocks(); });
function result(id: number, count = 1) {
  worker.emit("message", { id, type: "result", buffer: new Float32Array(count * KNOWLEDGE_DIMENSIONS).fill(id).buffer });
}

it("starts lazily, sends only one request at a time and reuses the same worker", async () => {
  expect(mock.Worker).not.toHaveBeenCalled();
  expect(await embedder.embed([])).toEqual([]); expect(mock.Worker).not.toHaveBeenCalled();
  const first = embedder.embed(["one", "two"]), second = embedder.embed(["three"]);
  expect(mock.Worker).toHaveBeenCalledExactlyOnceWith(new URL("../src/knowledge-embed-worker.js", import.meta.url),
    { workerData: { cacheDir: "/tmp/loom-fake-models" } });
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 1, texts: ["one", "two"] });
  result(99); expect(worker.postMessage).toHaveBeenCalledOnce();
  result(1, 2);
  const rows = await first;
  expect(rows.map((row) => row.length)).toEqual([384, 384]); expect(rows[0].buffer).toBe(rows[1].buffer);
  expect(rows[1][0]).toBe(1);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 2, texts: ["three"] });
  result(2); expect((await second)[0][0]).toBe(2);
  expect(mock.Worker).toHaveBeenCalledOnce(); expect(worker.terminate).not.toHaveBeenCalled();
});
it("reports model loading and embedding, and unsubscribes", async () => {
  const signal = vi.fn(), off = embedder.onState(signal);
  const request = embedder.embed(["one"]);
  worker.emit("message", { id: 1, type: "model" }); worker.emit("message", { id: 1, type: "embedding" });
  expect(signal.mock.calls).toEqual([["model"], ["embedding"]]);
  worker.emit("message", { id: 1, type: "model", downloading: true });
  expect(signal).toHaveBeenLastCalledWith("download");
  off(); worker.emit("message", { id: 1, type: "model" }); expect(signal).toHaveBeenCalledTimes(3);
  result(1); await request;
});
it("allows retry after a model request error without replacing the worker", async () => {
  const first = expect(embedder.embed(["one"])).rejects.toThrow("Knowledge embedding failed");
  const second = embedder.embed(["two"]);
  worker.emit("message", { id: 1, type: "error", reason: "The model file is incomplete or invalid." }); await first;
  expect(console.warn).toHaveBeenCalledExactlyOnceWith("Knowledge embedding:", "The model file is incomplete or invalid.");
  expect(embedder.unavailable).toBe(false); result(2); await second;
  expect(mock.Worker).toHaveBeenCalledOnce();
});
it.each(["error", "exit", "startup", "send", "invalid", "nonfinite"])("stays dead after %s and rejects every pending and future request", async (failure) => {
  const signal = vi.fn(); embedder.onState(signal);
  if (failure === "startup") mock.Worker.mockImplementationOnce(function () { throw new Error("startup"); });
  if (failure === "send") worker.postMessage.mockImplementationOnce(() => { throw new Error("send"); });
  const first = expect(embedder.embed(["one"])).rejects.toThrow("unavailable until restart");
  const second = expect(embedder.embed(["two"])).rejects.toThrow("unavailable until restart");
  if (failure === "error") worker.emit("error", new Error("fake native failure"));
  if (failure === "exit") worker.emit("exit", 0);
  if (failure === "invalid") result(1, 2);
  if (failure === "nonfinite") worker.emit("message", { id: 1, type: "result", buffer: new Float32Array(384).fill(NaN).buffer });
  await Promise.all([first, second]);
  await expect(embedder.embed(["three"])).rejects.toThrow("unavailable until restart");
  expect(embedder.unavailable).toBe(true); expect(signal).toHaveBeenCalledExactlyOnceWith("unavailable");
  expect(mock.Worker).toHaveBeenCalledOnce(); expect(worker.terminate).toHaveBeenCalledTimes(failure === "startup" ? 0 : 1);
  expect(console.warn).toHaveBeenCalledOnce();
});
it("closes once, rejects outstanding requests and never starts another worker", async () => {
  const pending = expect(embedder.embed(["one"])).rejects.toThrow("unavailable");
  await Promise.all([embedder.close(), embedder.close(), pending]);
  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(embedder.embed(["two"])).rejects.toThrow("unavailable");
  expect(mock.Worker).toHaveBeenCalledOnce();
});

it("runs a priority request ahead of both queued job batches after the active batch", async () => {
  const first = embedder.embed(["in flight"]), second = embedder.embed(["queued job one"]), third = embedder.embed(["queued job two"]);
  const search = embedder.embed(["prompt"], { priority: true });
  expect(worker.postMessage).toHaveBeenCalledOnce();
  result(1); await first;
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 4, texts: ["prompt"], cachedOnly: true });
  result(4); await search;
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 2, texts: ["queued job one"] });
  result(2); await second;
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 3, texts: ["queued job two"] });
  result(3); await third;
  expect(worker.terminate).not.toHaveBeenCalled(); expect(mock.Worker).toHaveBeenCalledOnce();
});

it("removes an aborted queued request immediately and never sends it", async () => {
  const controller = new AbortController(), first = embedder.embed(["job"]);
  const rejected = expect(embedder.embed(["prompt"], { priority: true, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  const later = embedder.embed(["later"]);
  controller.abort(); await rejected;
  result(1); await first;
  expect(worker.postMessage.mock.calls.map(([message]) => message.id)).toEqual([1, 3]);
  result(3); await later;
  expect(embedder.unavailable).toBe(false); expect(worker.terminate).not.toHaveBeenCalled();
});

it.each(["result", "error", "invalid"])("rejects an aborted in-flight search immediately and drops its late %s", async (type) => {
  const controller = new AbortController(), state = vi.fn(); embedder.onState(state);
  const rejected = expect(embedder.embed(["prompt"], { priority: true, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  const later = embedder.embed(["job"]);
  worker.emit("message", { id: 1, type: "model", downloading: true });
  controller.abort(); await rejected;
  expect(worker.postMessage).toHaveBeenCalledOnce();
  worker.emit("message", { id: 1, type: "embedding" });
  worker.emit("message", { id: 1, type, buffer: new Float32Array(384).fill(NaN).buffer });
  expect(worker.postMessage).toHaveBeenLastCalledWith({ id: 2, texts: ["job"] });
  expect(state).not.toHaveBeenCalled(); expect(console.warn).not.toHaveBeenCalled();
  result(2); await later;
  expect(embedder.unavailable).toBe(false); expect(worker.terminate).not.toHaveBeenCalled(); expect(mock.Worker).toHaveBeenCalledOnce();
});

it("does not start a worker for an already aborted request and removes settled abort listeners", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(embedder.embed(["prompt"], { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(mock.Worker).not.toHaveBeenCalled();
  const next = new AbortController(), remove = vi.spyOn(next.signal, "removeEventListener");
  const request = embedder.embed(["prompt"], { signal: next.signal }); result(1); await request;
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  next.abort(); expect(embedder.unavailable).toBe(false);
});
