import { parentPort, workerData } from "node:worker_threads";
import { buildKnowledgeIndex } from "./knowledge-index.js";
import type { KnowledgeIndex } from "./agents/knowledge-index.js";

const { folder, previous, force } = workerData as { folder: string; previous?: KnowledgeIndex; force: boolean };
try {
  const index = await buildKnowledgeIndex(folder, previous, { force,
    progress: (done, total) => parentPort!.postMessage({ type: "progress", done, total }),
  });
  parentPort!.postMessage({ type: "result", index });
} catch {
  parentPort!.postMessage({ type: "failed" });
}
