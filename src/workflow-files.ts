import fs from "node:fs/promises";
import { MAX_RUNS_BYTES, MAX_RUNS_KEPT, readRunFiles, runFiles } from "./run-file-reader.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";
import { normalizeWorkflowRun } from "./workflows/workflow-run-validation.js";
import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { assertAgentsExist } from "./agent-references.js";
import { nameSlug } from "./text-validation.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import type { SavedWorkflow, WorkflowInput, WorkflowRun } from "./workflows/workflow.js";
import { normalizeSavedWorkflow, normalizeWorkflow, workflowId } from "./workflows/workflow-validation.js";

const runFileName = (name: string) => /^\d{8}T\d{9}Z-[a-z0-9-]+\.json$/.test(name);

const agentIds = (workflow: WorkflowInput) => workflow.steps.map((step) => step.agentId);
const projectIds = (workflow: WorkflowInput) => workflow.steps.flatMap((step) => step.projectId ? [step.projectId] : []);

export class WorkflowFileStore extends SafeDirectory {
  private readonly directory: string;
  constructor(root: string, private readonly agentExists: (id: string) => Promise<boolean>, private readonly projectExists: (id: string) => Promise<boolean>,
    private readonly isRunning: (id: string) => boolean) {
    super(root);
    this.directory = join(this.root, "workflows");
  }
  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
    await this.queued(async () => {
      const entries = await fs.readdir(this.directory, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          workflowId(entry.name);
          const directory = join(this.directory, entry.name, "runs");
          // Only one run can be active. Bound recovery to the newest five files;
          // older running records are left unchanged, including hand-edited history.
          for (const { name, run } of await this.readRuns(directory, 5)) {
            if (run.status !== "running") continue;
            try {
              const running = run.steps.filter((step) => step.status === "running");
              const interrupted = running.length ? running : [run.steps.find((step) => step.status === "pending")!];
              for (const step of interrupted) { step.status = "failed"; step.error = S.workflows.runErrors.closedDuringRun; }
              for (const step of run.steps) if (step.status === "pending") step.status = "cancelled";
              run.status = "failed"; run.finishedAt = new Date().toISOString();
              await this.replaceFiles(this.directory, directory, { [name]: json(run) });
            } catch { /* Leave this run on disk for recovery at the next startup. */ }
          }
        } catch { /* A broken workflow folder must not prevent other workflows from recovering. */ }
      }
    });
  }
  list(): Promise<SavedWorkflow[]> {
    return this.queued(async () => (await this.listJsonFolders(this.directory, "workflow.json", normalizeSavedWorkflow))
      .filter((item) => item.id !== "new").sort(compareByCreatedAtThenName));
  }
  async get(rawId: unknown): Promise<SavedWorkflow | undefined> {
    const id = workflowId(rawId);
    return this.queued(async () => {
      if (!(await this.stat(join(this.directory, id, "workflow.json")))) return undefined;
      return this.read(id);
    });
  }
  private async read(id: string): Promise<SavedWorkflow> {
    return { ...await this.readJson(join(this.directory, id, "workflow.json"), normalizeSavedWorkflow), id };
  }
  private async checkReferences(input: WorkflowInput, saved?: SavedWorkflow): Promise<void> {
    await assertAgentsExist(agentIds(input), this.agentExists, new Set(saved ? agentIds(saved) : []));
    await assertAgentsExist(projectIds(input), this.projectExists, new Set(saved ? projectIds(saved) : []));
  }
  async create(input: unknown): Promise<SavedWorkflow> {
    const normalized = normalizeWorkflow(input);
    return this.queued(async () => {
      await this.checkReferences(normalized);
      const now = new Date().toISOString();
      const workflow = { ...normalized, createdAt: now, updatedAt: now };
      const slug = nameSlug(workflow.name, "workflow");
      // Include the final unique id in the same atomic folder creation.
      const id = await this.createUniqueFolder(this.directory, slug === "new" ? "new-workflow" : slug,
        (id) => ({ "workflow.json": json({ ...workflow, id }) }));
      return { ...workflow, id };
    });
  }
  async update(rawId: unknown, input: unknown): Promise<SavedWorkflow> {
    const id = workflowId(rawId);
    const normalized = normalizeWorkflow(input);
    return this.queued(async () => {
      const saved = await this.read(id);
      await this.checkReferences(normalized, saved);
      const workflow = { ...normalized, id, createdAt: saved.createdAt, updatedAt: new Date().toISOString() };
      await this.replaceFiles(this.directory, join(this.directory, id), { "workflow.json": json(workflow) }, { "workflow.json": undefined });
      return workflow;
    });
  }
  async delete(rawId: unknown): Promise<void> {
    const id = workflowId(rawId);
    return this.queued(async () => {
      const latest = await this.readLatestRun(id);
      if (this.isRunning(id) || latest?.status === "paused") throw new StorageError("busy");
      await this.removeFolder(this.directory, id);
    });
  }
  async writeRun(rawId: unknown, input: WorkflowRun, createdAt: string): Promise<boolean> {
    const id = workflowId(rawId);
    const run = normalizeWorkflowRun(input);
    return this.queued(async () => {
      if (!(await this.stat(join(this.directory, id, "workflow.json")))) return false;
      if ((await this.read(id)).createdAt !== createdAt) return false;
      const directory = join(this.directory, id, "runs");
      await this.ensureDirectory(directory);
      // A stable suffix lets every transition atomically replace the same run file.
      const name = `${run.startedAt.replace(/[-:.]/g, "")}-${run.id}.json`;
      const exists = !!await this.stat(join(directory, name));
      await this.replaceFiles(this.directory, directory, { [name]: json(run) });
      if (!exists) {
        const others = (await runFiles(directory, runFileName)).filter((entry) => entry.name !== name);
        for (const entry of others.slice(MAX_RUNS_KEPT - 1)) await this.remove(join(directory, entry.name));
      }
      return true;
    });
  }
  async listRuns(rawId: unknown): Promise<WorkflowRun[]> {
    const id = workflowId(rawId);
    return this.queued(async () => (await this.readRuns(join(this.directory, id, "runs"))).map(({ run }) => run));
  }
  async latestRun(rawId: unknown): Promise<WorkflowRun | undefined> {
    const id = workflowId(rawId);
    return this.queued(() => this.readLatestRun(id));
  }
  private async readLatestRun(id: string): Promise<WorkflowRun | undefined> {
    const [latest] = await this.readRuns(join(this.directory, id, "runs"), 5, Infinity);
    return latest?.run;
  }
  private readRuns(directory: string, maxFiles?: number, maxBytes = MAX_RUNS_BYTES): Promise<{ name: string; run: WorkflowRun }[]> {
    // Twenty capped replies and prompts, even with JSON escaping, fit in 32 MiB.
    return readRunFiles(directory, {
      stat: (path) => this.stat(path), normalize: normalizeWorkflowRun, accept: runFileName,
      maxFileBytes: 32 * 1024 * 1024, maxBytes, maxFiles,
    });
  }
}
