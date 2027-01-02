import { parentPort, workerData } from "node:worker_threads";
import { buildKnowledgeIndex } from "./knowledge-index.js";
import type { KnowledgeWork } from "./knowledge-jobs.js";

const { folder, listing, previous, force } = workerData as KnowledgeWork;
try {
  const index = await buildKnowledgeIndex(folder, previous, {
    force,
    listing,
    progress: (done, total) => parentPort!.postMessage({ type: "progress", done, total }),
  });
  parentPort!.postMessage({ type: "result", index });
} catch {
  parentPort!.postMessage({ type: "failed" });
}
