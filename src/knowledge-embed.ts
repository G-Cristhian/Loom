import { Worker } from "node:worker_threads";
import { embeddingFailureReason } from "./knowledge-embed-errors.js";
import { KNOWLEDGE_DIMENSIONS } from "./agents/knowledge-vectors.js";

export type EmbedderState = "model" | "download" | "embedding" | "unavailable";
export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
  close(): Promise<void>;
  readonly unavailable: boolean;
  onState(listener: (state: EmbedderState) => void): () => void;
}
interface Request {
  id: number; texts: string[]; resolve: (rows: Float32Array[]) => void; reject: (error: Error) => void;
}

/** One lazy worker for the app's lifetime. Native ONNX bindings cannot be loaded in a replacement worker. */
export function createWorkerEmbedder(cacheDir: string): Embedder {
  let worker: Worker | undefined, active: Request | undefined, nextId = 0;
  let dead = false, closing: Promise<void> | undefined;
  const queue: Request[] = [];
  const listeners = new Set<(state: EmbedderState) => void>();
  const signal = (state: EmbedderState) => { for (const listener of listeners) listener(state); };
  function fail(reason = "The embedding worker stopped.", warn = true) {
    if (dead) return;
    dead = true;
    if (warn) console.warn("Knowledge embedding:", reason);
    closing ??= worker ? worker.terminate().then(() => {}, () => {}) : Promise.resolve();
    const error = new Error("Knowledge embedder is unavailable until restart");
    active?.reject(error); active = undefined;
    for (const request of queue.splice(0)) request.reject(error);
    signal("unavailable");
  }
  function send() {
    if (dead || active || !queue.length) return;
    active = queue.shift()!;
    try {
      if (!worker) {
        worker = new Worker(new URL("./knowledge-embed-worker.js", import.meta.url), { workerData: { cacheDir } });
        worker.on("error", (error) => fail(embeddingFailureReason(error)));
        worker.on("exit", () => fail());
        worker.on("message", (message) => {
          if (!active || message?.id !== active.id) return;
          if (message.type === "model" || message.type === "embedding") { signal(message.type === "model" && message.downloading === true ? "download" : message.type); return; }
          const request = active;
          if (message.type === "error") {
            active = undefined;
            console.warn("Knowledge embedding:", typeof message.reason === "string" ? message.reason : "The model request failed.");
            request.reject(new Error("Knowledge embedding failed"));
          } else if (message.type === "result" && message.buffer instanceof ArrayBuffer
            && message.buffer.byteLength === request.texts.length * KNOWLEDGE_DIMENSIONS * 4) {
            const values = new Float32Array(message.buffer);
            if (!values.every(Number.isFinite)) { fail("The model returned non-finite embedding values."); return; }
            active = undefined;
            request.resolve(request.texts.map((_, i) => values.subarray(i * KNOWLEDGE_DIMENSIONS, (i + 1) * KNOWLEDGE_DIMENSIONS)));
          } else { fail("The model returned invalid embedding output."); return; }
          send();
        });
      }
      worker.postMessage({ id: active.id, texts: active.texts });
    } catch (error) { fail(embeddingFailureReason(error)); }
  }
  return {
    get unavailable() { return dead; },
    onState(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    embed(texts) {
      if (dead) return Promise.reject(new Error("Knowledge embedder is unavailable until restart"));
      if (!texts.length) return Promise.resolve([]);
      return new Promise((resolve, reject) => {
        queue.push({ id: ++nextId, texts: [...texts], resolve, reject }); send();
      });
    },
    close() {
      if (!closing) {
        listeners.clear(); fail(undefined, false);
      }
      return closing!;
    },
  };
}
