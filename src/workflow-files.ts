import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { assertAgentsExist } from "./agent-references.js";
import { nameSlug } from "./text-validation.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import type { SavedWorkflow, WorkflowInput } from "./workflows/workflow.js";
import { normalizeSavedWorkflow, normalizeWorkflow, workflowId } from "./workflows/workflow-validation.js";

const agentIds = (workflow: WorkflowInput) => workflow.steps.map((step) => step.agentId);
const projectIds = (workflow: WorkflowInput) => workflow.steps.flatMap((step) => step.projectId ? [step.projectId] : []);

export class WorkflowFileStore extends SafeDirectory {
  private readonly directory: string;
  constructor(root: string, private readonly agentExists: (id: string) => Promise<boolean>, private readonly projectExists: (id: string) => Promise<boolean>) {
    super(root);
    this.directory = join(this.root, "workflows");
  }
  async initialize(): Promise<void> { await this.initializeDirectory(this.directory); }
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
  delete(id: unknown): Promise<void> { return this.deleteItem(this.directory, id); }
}
