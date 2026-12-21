import type { SavedAgent } from "./agents/agent.js";
import type { KnowledgeBaseListing } from "./agents/knowledge-base.js";
import { Worker } from "node:worker_threads";
import type { AgentFileStore } from "./agent-files.js";
import type { Embedder } from "./knowledge-embed.js";
import { KNOWLEDGE_DIMENSIONS, type KnowledgeVectors } from "./agents/knowledge-vectors.js";
import { listKnowledgeBaseFiles } from "./knowledge-base-files.js";
import { knowledgeIndexChanged, knowledgeIndexStatus, type KnowledgeBaseEvent, type KnowledgeBaseStatus, type KnowledgeIndex } from "./agents/knowledge-index.js";

const KNOWLEDGE_PROGRESS_INTERVAL_MS = 250;
const KNOWLEDGE_WORKER_STALL_MS = 2 * 60 * 1000;

export interface KnowledgeWork { folder: string; listing: KnowledgeBaseListing; previous?: KnowledgeIndex; force: boolean }
export interface KnowledgeTask { result: Promise<KnowledgeIndex>; cancel(): void }
export type KnowledgeWorker = (work: KnowledgeWork, progress: (done: number, total: number) => void) => KnowledgeTask;

export const startKnowledgeWorker: KnowledgeWorker = (work, progress) => {
  // tsc emits this sibling entry into dist, beside this module.
  const worker = new Worker(new URL("./knowledge-worker.js", import.meta.url), { workerData: work });
  const result = new Promise<KnowledgeIndex>((resolve, reject) => {
    worker.on("message", (message) => {
      if (message.type === "progress") progress(message.done, message.total);
      else if (message.type === "result") resolve(message.index);
      else reject(new Error("Knowledge indexing failed"));
    });
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("Knowledge worker exited")));
  });
  return { result, cancel: () => { void worker.terminate().catch(() => {}); } };
};

interface Job {
  folder: string; listing: KnowledgeBaseListing; force: boolean; stop?: () => void; readFiles: boolean; rerun: boolean; rerunForce: boolean; cancelled: boolean;
  status: Extract<KnowledgeBaseStatus, { state: "indexing" }>; task?: KnowledgeTask;
}
export class KnowledgeJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly failures = new Set<string>();
  private readonly embedFailures = new Set<string>();
  private readonly observed = new Set<string>();
  private readonly revisions = new Map<string, number>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeEmbedder?: () => void;

  constructor(private readonly store: Pick<AgentFileStore, "get" | "readKnowledgeIndex" | "writeKnowledgeIndex" | "readKnowledgeVectors" | "writeKnowledgeVectors" | "onKnowledgeBaseChanged">,
    private readonly embedder: Embedder,
    private readonly emit: (event: KnowledgeBaseEvent) => void = () => {}, private readonly worker: KnowledgeWorker = startKnowledgeWorker,
    private readonly stallTimeoutMs = KNOWLEDGE_WORKER_STALL_MS) {
    this.unsubscribe = store.onKnowledgeBaseChanged((id, folder) => {
      this.cancel(id);
      if (folder) void this.check(id);
    });
    this.unsubscribeEmbedder = embedder.onState?.((state) => {
      if (state !== "unavailable") return;
      for (const id of this.observed) {
        if (!this.jobs.has(id)) void this.status(id).then((status) => {
          if (!this.closed && !this.jobs.has(id)) this.emit({ agentId: id, ...status });
        }).catch(() => {});
      }
    });
  }

  async status(id: string, saved?: SavedAgent): Promise<KnowledgeBaseStatus> {
    this.observed.add(id);
    saved ??= await this.store.get(id);
    if (!saved?.knowledgeBase) return { state: "none" };
    const job = this.jobs.get(id);
    if (job) return job.status;
    if (this.failures.has(id)) return { state: "failed" };
    const index = await this.store.readKnowledgeIndex(id);
    if (index?.folder !== saved.knowledgeBase.folder) return { state: "notIndexed" };
    const vectors = await this.store.readKnowledgeVectors(id);
    const embedError = this.embedFailures.has(id) || !!this.embedder.unavailable;
    return knowledgeIndexStatus(index, !embedError && !!vectors, embedError);
  }

  async check(id: string, force = false): Promise<KnowledgeBaseStatus> {
    this.observed.add(id);
    if (this.closed) return { state: "none" };
    const active = this.jobs.get(id);
    if (active) {
      active.rerun = true; active.rerunForce ||= force;
      return active.status;
    }
    const revision = this.revisions.get(id);
    try {
      const saved = await this.store.get(id);
      if (!saved?.knowledgeBase) return { state: "none" };
      const folder = saved.knowledgeBase.folder;
      const previous = await this.store.readKnowledgeIndex(id);
      // Read against the old chunk order before a new index replaces it.
      const vectors = await this.store.readKnowledgeVectors(id);
      const listing = await listKnowledgeBaseFiles(folder);
      if (this.closed || revision !== this.revisions.get(id)) return this.status(id);
      if (this.jobs.has(id)) return this.check(id, force);
      if (listing.status !== "ok") throw new Error("Knowledge folder is missing");
      this.failures.delete(id);
      const changed = knowledgeIndexChanged(folder, listing, previous);
      if (!force && !changed && (vectors || this.embedder.unavailable)) {
        const embedError = this.embedFailures.has(id) || !!this.embedder.unavailable;
        return knowledgeIndexStatus(previous!, !!vectors && !embedError, embedError);
      }
      const readFiles = changed || (force && !!vectors && !this.embedFailures.has(id));
      const job: Job = { folder, listing, force, readFiles, rerun: false, rerunForce: false, cancelled: false,
        status: { state: "indexing", phase: readFiles ? "reading" : "embedding", done: 0,
          total: readFiles ? listing.files.length : previous!.chunks.length } };
      this.jobs.set(id, job);
      this.emit({ agentId: id, ...job.status });
      this.tail = this.tail.then(() => this.run(id, job, previous, vectors));
      return job.status;
    } catch {
      if (revision !== this.revisions.get(id) || this.closed) return this.status(id);
      this.failures.add(id);
      this.emit({ agentId: id, state: "failed" });
      return { state: "failed" };
    }
  }

  private async run(id: string, job: Job, previous?: KnowledgeIndex, cached?: KnowledgeVectors): Promise<void> {
    const current = () => !job.cancelled && this.jobs.get(id) === job;
    if (!current()) return;
    let lastProgress = 0;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let rejectStopped!: (error: Error) => void;
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
    // An embed-only run with no missing rows may be cancelled during the vector write.
    void stopped.catch(() => {});
    // Cancellation also interrupts embedding waits, without terminating the shared embedder.
    job.stop = () => rejectStopped(new Error("Knowledge job cancelled"));
    const heartbeat = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => rejectStopped(new Error("Knowledge worker stalled")), this.stallTimeoutMs);
    };
    let index: KnowledgeIndex | undefined;
    const progress = (phase: "reading" | "model" | "embedding", done: number, total: number) => {
      if (!current()) return;
      const changed = job.status.phase !== phase;
      job.status = { state: "indexing", phase, done, total };
      if (changed || Date.now() - lastProgress >= KNOWLEDGE_PROGRESS_INTERVAL_MS) {
        lastProgress = Date.now(); this.emit({ agentId: id, ...job.status });
      }
    };
    let off: (() => void) | undefined;
    try {
      if (job.readFiles) {
        heartbeat();
        job.task = this.worker({ folder: job.folder, listing: job.listing, previous, force: job.force }, (done, total) => {
          if (!current()) return;
          heartbeat(); progress("reading", done, total);
        });
        const result = await Promise.race([job.task.result, stopped]);
        clearTimeout(watchdog);
        if (!current() || !await this.store.writeKnowledgeIndex(id, result, current) || !current()) return;
        index = result;
      } else index = previous!;
      if (!current()) return;
      if (this.embedder.unavailable) throw new Error("Knowledge embedder is unavailable");
      const rows = new Map(cached?.ids.map((id, i) => [id, cached.vectors.subarray(i * KNOWLEDGE_DIMENSIONS, (i + 1) * KNOWLEDGE_DIMENSIONS)]));
      const vectors = new Float32Array(index.chunks.length * KNOWLEDGE_DIMENSIONS);
      const missing: number[] = [];
      for (const [i, chunk] of index.chunks.entries()) {
        const row = rows.get(chunk.id);
        if (row) vectors.set(row, i * KNOWLEDGE_DIMENSIONS); else missing.push(i);
      }
      let done = 0;
      progress("embedding", done, missing.length);
      off = this.embedder.onState?.((state) => {
        if (state !== "unavailable") progress(state, done, missing.length);
      });
      for (let start = 0; start < missing.length; start += 32) {
        if (!current()) return;
        const batch = missing.slice(start, start + 32);
        const embedded = await Promise.race([this.embedder.embed(batch.map((i) => index!.chunks[i].text)), stopped]);
        if (!current()) return;
        if (embedded.length !== batch.length || embedded.some((row) => row.length !== KNOWLEDGE_DIMENSIONS || !row.every(Number.isFinite))) {
          throw new Error("Invalid embedding output");
        }
        batch.forEach((row, i) => vectors.set(embedded[i], row * KNOWLEDGE_DIMENSIONS));
        done += batch.length; progress("embedding", done, missing.length);
      }
      if (!current()) return;
      const written = await this.store.writeKnowledgeVectors(id, index, vectors, () => current() && !this.embedder.unavailable);
      if (!current()) return;
      if (this.embedder.unavailable) throw new Error("Knowledge embedder is unavailable");
      if (written) {
        this.embedFailures.delete(id);
        this.emit({ agentId: id, ...knowledgeIndexStatus(index, true) });
      }
    } catch {
      if (current()) {
        if (index) { this.embedFailures.add(id); this.emit({ agentId: id, ...knowledgeIndexStatus(index, false, true) }); }
        else { this.failures.add(id); this.emit({ agentId: id, state: "failed" }); }
      }
    } finally {
      clearTimeout(watchdog);
      job.stop = undefined;
      off?.();
      job.task?.cancel();
      if (current()) {
        this.jobs.delete(id);
        if (job.rerun) await this.check(id, job.rerunForce);
      }
    }
  }

  cancel(id: string): void {
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
    const job = this.jobs.get(id);
    if (job) { job.cancelled = true; job.stop?.(); job.task?.cancel(); this.jobs.delete(id); }
    this.failures.delete(id);
    this.embedFailures.delete(id);
    this.emit({ agentId: id, state: "none" });
  }

  async close(): Promise<void> {
    this.closed = true; this.unsubscribe(); this.unsubscribeEmbedder?.();
    for (const id of this.jobs.keys()) this.cancel(id);
    await this.tail;
  }
}
