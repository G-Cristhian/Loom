import fs from "node:fs/promises";
import { constants } from "node:fs";
import { readBounded } from "./bounded-file-reader.js";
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

const agentIds = (workflow: WorkflowInput) => workflow.steps.map((step) => step.agentId);
const projectIds = (workflow: WorkflowInput) => workflow.steps.flatMap((step) => step.projectId ? [step.projectId] : []);

export class WorkflowFileStore extends SafeDirectory {
  private readonly directory: string;
  constructor(root: string, private readonly agentExists: (id: string) => Promise<boolean>, private readonly projectExists: (id: string) => Promise<boolean>,
    private readonly isRunning: (id: string) => boolean = () => false) {
    super(root);
    this.directory = join(this.root, "workflows");
  }
  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
    await this.queued(async () => {
      const entries = await fs.readdir(this.directory, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try { workflowId(entry.name); } catch { continue; }
        const directory = join(this.directory, entry.name, "runs");
        for (const { name, run } of await this.readRuns(directory)) {
          if (run.status !== "running") continue;
          const current = run.steps.find((step) => step.status !== "done")!;
          current.status = "failed"; current.error = S.workflows.runErrors.closedDuringRun;
          for (const step of run.steps) if (step.status === "pending") step.status = "cancelled";
          run.status = "failed"; run.finishedAt = new Date().toISOString();
          await this.replaceFiles(this.directory, directory, { [name]: json(run) });
        }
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
      if (this.isRunning(id)) throw new StorageError("busy");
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
      await this.replaceFiles(this.directory, directory, { [name]: json(run) });
      return true;
    });
  }
  async listRuns(rawId: unknown): Promise<WorkflowRun[]> {
    const id = workflowId(rawId);
    return this.queued(async () => {
      const seen = new Set<string>();
      return (await this.readRuns(join(this.directory, id, "runs"))).map(({ run }) => run)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id))
        .filter((run) => { if (seen.has(run.id)) return false; seen.add(run.id); return true; });
    });
  }
  private async readRuns(directory: string): Promise<{ name: string; run: WorkflowRun }[]> {
    const info = await this.stat(directory);
    if (!info) return [];
    if (!info.isDirectory()) throw new StorageError("storage");
    const entries = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^\d{8}T\d{9}Z-[a-z0-9-]+\.json$/.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name));
    // Twenty capped replies and prompts, even with JSON escaping, fit in 32 MiB.
    const limit = 32 * 1024 * 1024;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const runs: { name: string; run: WorkflowRun }[] = [];
    for (const entry of entries) {
      try {
        const path = join(directory, entry.name);
        const info = await this.stat(path);
        if (!info?.isFile() || info.size > limit) continue;
        const file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const current = await file.stat();
          if (!current.isFile()) continue;
          const bytes = await readBounded(file, limit, current.size);
          if (bytes.length > limit) continue;
          runs.push({ name: entry.name, run: normalizeWorkflowRun(JSON.parse(decoder.decode(bytes))) });
        } finally { await file.close(); }
      } catch { /* Bad run files must not hide the rest of the history. */ }
    }
    return runs;
  }
}
