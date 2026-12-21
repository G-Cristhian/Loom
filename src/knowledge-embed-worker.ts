import { parentPort, workerData } from "node:worker_threads";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { KNOWLEDGE_MODEL, KNOWLEDGE_DTYPE } from "./agents/knowledge-vectors.js";
import { createKnowledgeModelCache } from "./knowledge-model-cache.js";
import { embeddingFailureReason } from "./knowledge-embed-errors.js";

const { cacheDir } = workerData as { cacheDir: string };
let extractor: FeatureExtractionPipeline | undefined;
type CreateExtractor = (task: "feature-extraction", model: string, options: { dtype: typeof KNOWLEDGE_DTYPE }) => Promise<FeatureExtractionPipeline>;

parentPort!.on("message", async ({ id, texts }: { id: number; texts: string[] }) => {
  try {
    if (!extractor) {
      const cache = createKnowledgeModelCache(cacheDir);
      const loading = async () => parentPort!.postMessage({ id, type: "model", downloading: !await cache.hasModel() });
      await loading();
      // Only this long-lived worker imports the native runtime. Repair retries stay here.
      const { env, pipeline } = await import("@huggingface/transformers");
      env.cacheDir = cacheDir;
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.useFSCache = false;
      env.useCustomCache = true;
      env.customCache = cache;
      const load = () => (pipeline as CreateExtractor)("feature-extraction", KNOWLEDGE_MODEL, { dtype: KNOWLEDGE_DTYPE });
      try { extractor = await load(); }
      catch (error) {
        if (!await cache.repair()) throw error;
        await loading();
        extractor = await load();
      }
    }
    parentPort!.postMessage({ id, type: "embedding" });
    const output = await extractor(texts, { pooling: "mean", normalize: true });
    if (!(output.data instanceof Float32Array)) {
      parentPort!.postMessage({ id, type: "invalid" }); return;
    }
    // Shape and finite values are validated once, at the receiving boundary in main.
    const values = new Float32Array(output.data);
    parentPort!.postMessage({ id, type: "result", buffer: values.buffer }, [values.buffer]);
  } catch (error) {
    parentPort!.postMessage({ id, type: "error", reason: embeddingFailureReason(error) });
  }
});
