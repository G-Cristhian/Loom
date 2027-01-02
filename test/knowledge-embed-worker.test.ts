import fs from "node:fs/promises";
import nodeFs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  KNOWLEDGE_MODEL,
  KNOWLEDGE_DTYPE,
  KNOWLEDGE_DIMENSIONS,
} from "../src/agents/knowledge-vectors.js";
import { fakeVector } from "./knowledge-embed-fixtures.js";

const mock = vi.hoisted(() => ({
  env: { cacheDir: "", allowLocalModels: true, allowRemoteModels: true },
  pipeline: vi.fn(),
  extract: vi.fn(),
  on: vi.fn(),
  postMessage: vi.fn(),
  workerData: { cacheDir: "" },
}));
vi.mock("@huggingface/transformers", () => ({ env: mock.env, pipeline: mock.pipeline }));
vi.mock("node:worker_threads", () => ({
  workerData: mock.workerData,
  parentPort: { on: mock.on, postMessage: mock.postMessage },
}));
let root: string,
  handle: (request: { id: number; texts: string[]; cachedOnly?: boolean }) => Promise<void>;
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  root = await fs.mkdtemp(join(tmpdir(), "loom-mocked-model-"));
  mock.workerData.cacheDir = join(root, "models");
  mock.pipeline.mockResolvedValue(mock.extract);
  mock.extract.mockImplementation(async (texts: string[]) => ({
    dims: [texts.length, KNOWLEDGE_DIMENSIONS],
    data: Float32Array.from(texts.flatMap((text) => [...fakeVector(text)])),
  }));
  await import("../src/knowledge-embed-worker.js");
  handle = mock.on.mock.calls[0][1];
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});

it("loads the q8 feature extractor once with the app cache and normalized mean pooling", async () => {
  expect(mock.pipeline).not.toHaveBeenCalled();
  await handle({ id: 7, texts: ["one", "two"] });
  expect(mock.env).toMatchObject({
    cacheDir: join(root, "models"),
    allowLocalModels: false,
    allowRemoteModels: true,
    useFSCache: false,
    useCustomCache: true,
    customCache: { match: expect.any(Function), put: expect.any(Function) },
  });
  expect(mock.pipeline).toHaveBeenCalledExactlyOnceWith("feature-extraction", KNOWLEDGE_MODEL, {
    dtype: KNOWLEDGE_DTYPE,
  });
  expect(mock.extract).toHaveBeenLastCalledWith(["one", "two"], {
    pooling: "mean",
    normalize: true,
  });
  expect(mock.postMessage.mock.calls.map(([message]) => message.type)).toEqual([
    "model",
    "embedding",
    "result",
  ]);
  const [message, transfer] = mock.postMessage.mock.calls.at(-1)!;
  expect(message.id).toBe(7);
  expect(transfer).toEqual([message.buffer]);
  expect(new Float32Array(message.buffer)).toEqual(
    Float32Array.from([...fakeVector("one"), ...fakeVector("two")]),
  );
  const received = structuredClone(message, { transfer });
  expect(message.buffer.byteLength).toBe(0);
  expect(received.buffer.byteLength).toBe(2 * 384 * 4);
  await handle({ id: 8, texts: ["three"] });
  expect(mock.pipeline).toHaveBeenCalledOnce();
});
it("answers a failed load safely and retries in the same worker", async () => {
  mock.pipeline.mockRejectedValueOnce(new Error("private download failure"));
  await handle({ id: 1, texts: ["one"] });
  expect(mock.postMessage).toHaveBeenLastCalledWith({
    id: 1,
    type: "error",
    reason: "The model download failed.",
  });
  await handle({ id: 2, texts: ["two"] });
  expect(mock.pipeline).toHaveBeenCalledTimes(2);
  expect(mock.postMessage.mock.calls.at(-1)![0].type).toBe("result");
});
it("reports a short safe inference reason", async () => {
  mock.extract.mockRejectedValueOnce(
    new Error("private inference failure /outside/userData and secret input"),
  );
  await handle({ id: 5, texts: ["private input"] });
  expect(mock.postMessage).toHaveBeenLastCalledWith({
    id: 5,
    type: "error",
    reason: "The model runtime could not complete the request.",
  });
});
it.each([false, true])(
  "repairs a truncated legacy cache and retries the pipeline once (second failure: %s)",
  async (failsAgain) => {
    const path = join(mock.workerData.cacheDir, KNOWLEDGE_MODEL, "onnx", "model_quantized.onnx");
    await fs.mkdir(join(path, ".."), { recursive: true });
    await fs.writeFile(path, "truncated");
    mock.pipeline.mockRejectedValueOnce(new Error(`Invalid protobuf at ${path}`));
    mock.pipeline.mockImplementationOnce(async () => {
      await expect(fs.stat(join(mock.workerData.cacheDir, KNOWLEDGE_MODEL))).rejects.toMatchObject({
        code: "ENOENT",
      });
      if (failsAgain) throw new Error("Invalid protobuf on retry");
      return mock.extract;
    });
    await handle({ id: 1, texts: ["one"] });
    expect(mock.pipeline).toHaveBeenCalledTimes(2);
    expect(mock.postMessage.mock.calls.slice(0, 2).map(([message]) => message)).toEqual([
      { id: 1, type: "model", downloading: false },
      { id: 1, type: "model", downloading: true },
    ]);
    expect(mock.postMessage.mock.calls.at(-1)![0]).toMatchObject(
      failsAgain
        ? { type: "error", reason: "The model file is incomplete or invalid." }
        : { type: "result" },
    );
  },
);
it("does not retry a failed first download with no cached model files", async () => {
  mock.pipeline.mockRejectedValue(new Error("offline download"));
  await handle({ id: 1, texts: ["one"] });
  expect(mock.pipeline).toHaveBeenCalledOnce();
  expect(mock.postMessage).toHaveBeenLastCalledWith({
    id: 1,
    type: "error",
    reason: "The model download failed.",
  });
});
it("reports non-float output as invalid so main can retire the broken worker", async () => {
  mock.extract.mockResolvedValueOnce({ data: [1, 2, 3] });
  await handle({ id: 1, texts: ["one"] });
  expect(mock.postMessage).toHaveBeenLastCalledWith({ id: 1, type: "invalid" });
});

it("skips a search with no cached model and lets a later job load it", async () => {
  await handle({ id: 1, texts: ["prompt"], cachedOnly: true });
  expect(mock.pipeline).not.toHaveBeenCalled();
  expect(mock.extract).not.toHaveBeenCalled();
  expect(mock.postMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: 1, type: "error" }),
  );
  await handle({ id: 2, texts: ["job"] });
  expect(mock.pipeline).toHaveBeenCalledOnce();
  expect(mock.env.allowRemoteModels).toBe(true);
});

it.each([false, true])(
  "loads only cached files for a search without download or repair (failure: %s)",
  async (fails) => {
    const path = join(mock.workerData.cacheDir, KNOWLEDGE_MODEL, "onnx", "model_quantized.onnx");
    await fs.mkdir(join(path, ".."), { recursive: true });
    await fs.writeFile(path, "fake model");
    if (fails) mock.pipeline.mockRejectedValueOnce(new Error("invalid model"));
    await handle({ id: 1, texts: ["prompt"], cachedOnly: true });
    expect(mock.pipeline).toHaveBeenCalledExactlyOnceWith("feature-extraction", KNOWLEDGE_MODEL, {
      dtype: KNOWLEDGE_DTYPE,
      local_files_only: true,
    });
    expect(mock.env).toMatchObject({
      allowRemoteModels: false,
      allowLocalModels: true,
      localModelPath: join(mock.workerData.cacheDir, ".no-local"),
    });
    expect(await fs.readFile(path, "utf8")).toBe("fake model");
    expect(mock.postMessage.mock.calls.at(-1)![0].type).toBe(fails ? "error" : "result");
    await handle({ id: 2, texts: ["job"] });
    expect(mock.pipeline).toHaveBeenCalledTimes(fails ? 2 : 1);
    expect(mock.postMessage.mock.calls.at(-1)![0].type).toBe("result");
  },
);

it.each(["regular", "symlink", "missing"])(
  "uses only the checked cache through installed hub.js for a %s file",
  async (kind) => {
    const model = join(mock.workerData.cacheDir, KNOWLEDGE_MODEL);
    await fs.mkdir(join(model, "onnx"), { recursive: true });
    await fs.writeFile(join(model, "onnx", "model_quantized.onnx"), "fake weights");
    const config = join(model, "config.json"),
      target = join(root, "outside-cache.json");
    await fs.writeFile(target, '{"fake":true}');
    if (kind === "symlink") await fs.symlink(target, config);
    if (kind === "regular") await fs.writeFile(config, '{"fake":true}');
    const hubUrl = new URL(
      "../node_modules/@huggingface/transformers/src/utils/hub.js",
      import.meta.url,
    ).href;
    const envUrl = new URL("../node_modules/@huggingface/transformers/src/env.js", import.meta.url)
      .href;
    const { getModelFile } = await import(/* @vite-ignore */ hubUrl);
    const { env } = await import(/* @vite-ignore */ envUrl);
    const fetch = vi.fn(() => {
      throw new Error("Unexpected network request");
    });
    vi.stubGlobal("fetch", fetch);
    const read = vi.spyOn(fs, "readFile"),
      stream = vi.spyOn(nodeFs, "createReadStream");
    mock.pipeline.mockImplementationOnce(async (_task, name, options) => {
      Object.assign(env, mock.env);
      expect(new TextDecoder().decode(await getModelFile(name, "config.json", true, options))).toBe(
        '{"fake":true}',
      );
      expect(
        new TextDecoder().decode(
          await getModelFile(name, "onnx/model_quantized.onnx", true, options),
        ),
      ).toBe("fake weights");
      return mock.extract;
    });
    await handle({ id: 1, texts: ["prompt"], cachedOnly: true });
    expect(mock.pipeline).toHaveBeenCalledOnce();
    expect(mock.postMessage.mock.calls.at(-1)![0].type).toBe(
      kind === "regular" ? "result" : "error",
    );
    if (kind !== "regular") {
      expect(mock.extract).not.toHaveBeenCalled();
      expect(read.mock.calls.some(([path]) => [config, target].includes(String(path)))).toBe(false);
    }
    expect(stream).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    await expect(fs.lstat(join(mock.workerData.cacheDir, ".no-local"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);
