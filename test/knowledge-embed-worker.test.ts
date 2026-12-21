import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KNOWLEDGE_MODEL, KNOWLEDGE_DTYPE, KNOWLEDGE_DIMENSIONS } from "../src/agents/knowledge-vectors.js";
import { fakeVector } from "./knowledge-embed-fixtures.js";

const mock = vi.hoisted(() => ({ env: { cacheDir: "", allowLocalModels: true, allowRemoteModels: true },
  pipeline: vi.fn(), extract: vi.fn(), on: vi.fn(), postMessage: vi.fn(), workerData: { cacheDir: "", allowRemoteModels: true } }));
vi.mock("@huggingface/transformers", () => ({ env: mock.env, pipeline: mock.pipeline }));
vi.mock("node:worker_threads", () => ({ workerData: mock.workerData, parentPort: { on: mock.on, postMessage: mock.postMessage } }));
let root: string, handle: (request: { id: number; texts: string[] }) => Promise<void>;
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks();
  root = await fs.mkdtemp(join(tmpdir(), "loom-mocked-model-"));
  mock.workerData.cacheDir = join(root, "models"); mock.workerData.allowRemoteModels = true;
  mock.pipeline.mockResolvedValue(mock.extract);
  mock.extract.mockImplementation(async (texts: string[]) => ({ dims: [texts.length, KNOWLEDGE_DIMENSIONS],
    data: Float32Array.from(texts.flatMap((text) => [...fakeVector(text)])) }));
  await import("../src/knowledge-embed-worker.js");
  handle = mock.on.mock.calls[0][1];
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it("loads the q8 feature extractor once with the app cache and normalized mean pooling", async () => {
  expect(mock.pipeline).not.toHaveBeenCalled();
  await handle({ id: 7, texts: ["one", "two"] });
  expect(mock.env).toEqual({ cacheDir: join(root, "models"), allowLocalModels: false, allowRemoteModels: true });
  expect(mock.pipeline).toHaveBeenCalledExactlyOnceWith("feature-extraction", KNOWLEDGE_MODEL, { dtype: KNOWLEDGE_DTYPE });
  expect(mock.extract).toHaveBeenLastCalledWith(["one", "two"], { pooling: "mean", normalize: true });
  expect(mock.postMessage.mock.calls.map(([message]) => message.type)).toEqual(["model", "embedding", "result"]);
  const [message, transfer] = mock.postMessage.mock.calls.at(-1)!;
  expect(message.id).toBe(7); expect(transfer).toEqual([message.buffer]);
  expect(new Float32Array(message.buffer)).toEqual(Float32Array.from([...fakeVector("one"), ...fakeVector("two")]));
  const received = structuredClone(message, { transfer });
  expect(message.buffer.byteLength).toBe(0); expect(received.buffer.byteLength).toBe(2 * 384 * 4);
  await handle({ id: 8, texts: ["three"] }); expect(mock.pipeline).toHaveBeenCalledOnce();
});
it("answers a failed load safely and retries in the same worker", async () => {
  mock.pipeline.mockRejectedValueOnce(new Error("private download failure"));
  await handle({ id: 1, texts: ["one"] });
  expect(mock.postMessage).toHaveBeenLastCalledWith({ id: 1, type: "error", error: "Knowledge embedding failed" });
  await handle({ id: 2, texts: ["two"] });
  expect(mock.pipeline).toHaveBeenCalledTimes(2); expect(mock.postMessage.mock.calls.at(-1)![0].type).toBe("result");
});
it("supports an offline empty-cache smoke test without remote or local model access", async () => {
  mock.workerData.allowRemoteModels = false;
  vi.resetModules(); await import("../src/knowledge-embed-worker.js");
  const offline = mock.on.mock.calls.at(-1)![1]; await offline({ id: 1, texts: ["one"] });
  expect(mock.env.allowRemoteModels).toBe(false); expect(mock.env.allowLocalModels).toBe(false);
});
it.each(["shape", "values", "inference"])("returns an error for invalid %s", async (kind) => {
  if (kind === "shape") mock.extract.mockResolvedValueOnce({ dims: [1, 12], data: new Float32Array(12) });
  if (kind === "values") mock.extract.mockResolvedValueOnce({ dims: [1, 384], data: new Float32Array(384).fill(NaN) });
  if (kind === "inference") mock.extract.mockRejectedValueOnce(new Error("private inference failure"));
  await handle({ id: 5, texts: ["one"] });
  expect(mock.postMessage).toHaveBeenLastCalledWith({ id: 5, type: "error", error: "Knowledge embedding failed" });
});
