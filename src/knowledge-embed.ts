import { record } from "./record.js";
import { Worker } from "node:worker_threads";
import { embeddingFailureReason } from "./knowledge-embed-errors.js";
import { KNOWLEDGE_DIMENSIONS } from "./agents/knowledge-vectors.js";

export type EmbedderState = "model" | "download" | "embedding" | "unavailable";
export interface EmbedOptions {
  priority?: boolean;
  signal?: AbortSignal;
}
export interface Embedder {
  embed(texts: string[], options?: EmbedOptions): Promise<Float32Array[]>;
  close(): Promise<void>;
  readonly unavailable: boolean;
  busyMs(): number;
  onState(listener: (state: EmbedderState) => void): () => void;
}
interface Request {
  id: number;
  texts: string[];
  resolve: (rows: Float32Array[]) => void;
  reject: (error: Error) => void;
  priority: boolean;
  aborted: boolean;
}

export function createWorkerEmbedder(
  cacheDir: string,
  now: () => number = () => performance.now(),
): Embedder {
  let worker: Worker | undefined,
    active: Request | undefined,
    nextId = 0;
  let startedAt = 0;
  let dead = false,
    closing: Promise<void> | undefined;
  const queue: Request[] = [];
  const listeners = new Set<(state: EmbedderState) => void>();
  const signal = (state: EmbedderState) => {
    for (const listener of listeners) listener(state);
  };
  function fail(reason = "The embedding worker stopped.", warn = true) {
    if (dead) return;
    dead = true;
    if (warn) console.warn("Knowledge embedding:", reason);
    closing ??= worker
      ? worker.terminate().then(
          () => {},
          () => {},
        )
      : Promise.resolve();
    const error = new Error("Knowledge embedder is unavailable until restart");
    active?.reject(error);
    active = undefined;
    for (const request of queue.splice(0)) request.reject(error);
    signal("unavailable");
  }
  function send() {
    if (dead || active || !queue.length) return;
    active = queue.shift()!;
    startedAt = now();
    try {
      if (!worker) {
        worker = new Worker(new URL("./knowledge-embed-worker.js", import.meta.url), {
          workerData: { cacheDir },
        });
        worker.on("error", (error) => fail(embeddingFailureReason(error)));
        worker.on("exit", () => fail());
        worker.on("message", (value: unknown) => {
          const message = record(value);
          if (!active || !message || message.id !== active.id) return;
          if (message.type === "model" || message.type === "embedding") {
            if (!active.priority && !active.aborted)
              signal(
                message.type === "model" && message.downloading === true
                  ? "download"
                  : message.type,
              );
            return;
          }
          const request = active;
          if (request.aborted) {
            active = undefined;
            send();
            return;
          }
          if (message.type === "error") {
            active = undefined;
            if (!request.priority)
              console.warn(
                "Knowledge embedding:",
                typeof message.reason === "string" ? message.reason : "The model request failed.",
              );
            request.reject(new Error("Knowledge embedding failed"));
          } else if (
            message.type === "result" &&
            message.buffer instanceof ArrayBuffer &&
            message.buffer.byteLength === request.texts.length * KNOWLEDGE_DIMENSIONS * 4
          ) {
            const values = new Float32Array(message.buffer);
            if (!values.every(Number.isFinite)) {
              fail("The model returned non-finite embedding values.");
              return;
            }
            active = undefined;
            request.resolve(
              request.texts.map((_, i) =>
                values.subarray(i * KNOWLEDGE_DIMENSIONS, (i + 1) * KNOWLEDGE_DIMENSIONS),
              ),
            );
          } else {
            fail("The model returned invalid embedding output.");
            return;
          }
          send();
        });
      }
      worker.postMessage({
        id: active.id,
        texts: active.texts,
        ...(active.priority ? { cachedOnly: true } : {}),
      });
    } catch (error) {
      fail(embeddingFailureReason(error));
    }
  }
  return {
    get unavailable() {
      return dead;
    },
    busyMs() {
      return active ? now() - startedAt : 0;
    },
    onState(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    embed(texts, options = {}) {
      if (options.signal?.aborted)
        return Promise.reject(new DOMException("The operation was aborted", "AbortError"));
      if (dead) return Promise.reject(new Error("Knowledge embedder is unavailable until restart"));
      if (!texts.length) return Promise.resolve([]);
      return new Promise((resolve, reject) => {
        const cleanup = () => options.signal?.removeEventListener("abort", abort);
        const request: Request = {
          id: ++nextId,
          texts: [...texts],
          priority: !!options.priority,
          aborted: false,
          resolve: (rows) => {
            cleanup();
            resolve(rows);
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        };
        const abort = () => {
          request.aborted = true;
          const index = queue.indexOf(request);
          if (index >= 0) queue.splice(index, 1);
          request.reject(new DOMException("The operation was aborted", "AbortError"));
        };
        options.signal?.addEventListener("abort", abort, { once: true });
        if (options.priority) {
          const firstJob = queue.findIndex((queued) => !queued.priority);
          queue.splice(firstJob < 0 ? queue.length : firstJob, 0, request);
        } else queue.push(request);
        send();
      });
    },
    close() {
      if (!closing) {
        listeners.clear();
        fail(undefined, false);
      }
      return closing!;
    },
  };
}
