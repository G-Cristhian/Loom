import { parentPort, workerData } from "node:worker_threads";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { KNOWLEDGE_MODEL, KNOWLEDGE_DTYPE, KNOWLEDGE_DIMENSIONS } from "./agents/knowledge-vectors.js";

const { cacheDir, allowRemoteModels = true } = workerData as { cacheDir: string; allowRemoteModels?: boolean };
let extractor: FeatureExtractionPipeline | undefined;
type CreateExtractor = (task: "feature-extraction", model: string, options: { dtype: typeof KNOWLEDGE_DTYPE }) => Promise<FeatureExtractionPipeline>;

parentPort!.on("message", async ({ id, texts }: { id: number; texts: string[] }) => {
  try {
    if (!extractor) {
      parentPort!.postMessage({ id, type: "model" });
      // Only this long-lived worker imports the native runtime. A load failure can be retried here.
      const { env, pipeline } = await import("@huggingface/transformers");
      env.cacheDir = cacheDir;
      env.allowLocalModels = false;
      // Tests disable remote access while exercising the emitted worker with an empty cache.
      env.allowRemoteModels = allowRemoteModels;
      extractor = await (pipeline as CreateExtractor)("feature-extraction", KNOWLEDGE_MODEL, { dtype: KNOWLEDGE_DTYPE });
    }
    parentPort!.postMessage({ id, type: "embedding" });
    const output = await extractor(texts, { pooling: "mean", normalize: true });
    if (output.dims.length !== 2 || output.dims[0] !== texts.length || output.dims[1] !== KNOWLEDGE_DIMENSIONS
      || !(output.data instanceof Float32Array) || !output.data.every(Number.isFinite)) throw new Error("Invalid embedding output");
    const values = new Float32Array(output.data);
    parentPort!.postMessage({ id, type: "result", buffer: values.buffer }, [values.buffer]);
  } catch {
    parentPort!.postMessage({ id, type: "error", error: "Knowledge embedding failed" });
  }
});
