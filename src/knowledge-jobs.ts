import type { SavedAgent } from "./agents/agent.js";
import type { KnowledgeBaseListing } from "./agents/knowledge-base.js";
import { Worker } from "node:worker_threads";
import type { AgentFileStore } from "./agent-files.js";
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
  folder: string; listing: KnowledgeBaseListing; force: boolean; stop?: () => void; rerun: boolean; rerunForce: boolean; cancelled: boolean;
  status: Extract<KnowledgeBaseStatus, { state: "indexing" }>; task?: KnowledgeTask;
}
export class KnowledgeJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly failures = new Set<string>();
  private readonly revisions = new Map<string, number>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly store: Pick<AgentFileStore, "get" | "readKnowledgeIndex" | "writeKnowledgeIndex" | "onKnowledgeBaseChanged">,
    private readonly emit: (event: KnowledgeBaseEvent) => void = () => {}, private readonly worker: KnowledgeWorker = startKnowledgeWorker,
    private readonly stallTimeoutMs = KNOWLEDGE_WORKER_STALL_MS) {
    this.unsubscribe = store.onKnowledgeBaseChanged((id, folder) => {
      this.cancel(id);
      if (folder) void this.check(id);
    });
  }

  async status(id: string, saved?: SavedAgent): Promise<KnowledgeBaseStatus> {
    saved ??= await this.store.get(id);
    if (!saved?.knowledgeBase) return { state: "none" };
    const job = this.jobs.get(id);
    if (job) return job.status;
    if (this.failures.has(id)) return { state: "failed" };
    const index = await this.store.readKnowledgeIndex(id);
    return index?.folder === saved.knowledgeBase.folder ? knowledgeIndexStatus(index) : { state: "notIndexed" };
  }

  async check(id: string, force = false): Promise<KnowledgeBaseStatus> {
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
      const listing = await listKnowledgeBaseFiles(folder);
      if (this.closed || revision !== this.revisions.get(id)) return this.status(id);
      if (this.jobs.has(id)) return this.check(id, force);
      if (listing.status !== "ok") throw new Error("Knowledge folder is missing");
      this.failures.delete(id);
      if (!force && !knowledgeIndexChanged(folder, listing, previous)) return knowledgeIndexStatus(previous!);
      const job: Job = { folder, listing, force, rerun: false, rerunForce: false, cancelled: false,
        status: { state: "indexing", done: 0, total: listing.files.length } };
      this.jobs.set(id, job);
      this.emit({ agentId: id, ...job.status });
      this.tail = this.tail.then(() => this.run(id, job, previous));
      return job.status;
    } catch {
      if (revision !== this.revisions.get(id) || this.closed) return this.status(id);
      this.failures.add(id);
      this.emit({ agentId: id, state: "failed" });
      return { state: "failed" };
    }
  }

  private async run(id: string, job: Job, previous?: KnowledgeIndex): Promise<void> {
    const current = () => !job.cancelled && this.jobs.get(id) === job;
    if (!current()) return;
    let lastProgress = 0;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let rejectStopped!: (error: Error) => void;
    const stopped = new Promise<never>((_, reject) => { rejectStopped = reject; });
    job.stop = () => rejectStopped(new Error("Knowledge worker cancelled"));
    const heartbeat = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => rejectStopped(new Error("Knowledge worker stalled")), this.stallTimeoutMs);
    };
    try {
      heartbeat();
      job.task = this.worker({ folder: job.folder, listing: job.listing, previous, force: job.force }, (done, total) => {
        if (!current()) return;
        heartbeat();
        job.status = { state: "indexing", done, total };
        if (Date.now() - lastProgress >= KNOWLEDGE_PROGRESS_INTERVAL_MS) {
          lastProgress = Date.now(); this.emit({ agentId: id, ...job.status });
        }
      });
      const index = await Promise.race([job.task.result, stopped]);
      clearTimeout(watchdog);
      if (current() && await this.store.writeKnowledgeIndex(id, index, current) && current()) {
        this.emit({ agentId: id, ...knowledgeIndexStatus(index) });
      }
    } catch {
      if (current()) { this.failures.add(id); this.emit({ agentId: id, state: "failed" }); }
    } finally {
      clearTimeout(watchdog);
      job.stop = undefined;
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
    this.emit({ agentId: id, state: "none" });
  }

  async close(): Promise<void> {
    this.closed = true; this.unsubscribe();
    for (const id of this.jobs.keys()) this.cancel(id);
    await this.tail;
  }
}
