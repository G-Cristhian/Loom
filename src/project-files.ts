import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import { StorageError } from "./storage-result.js";
import type { Project, SavedProject } from "./projects/project.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { normalizeProject, normalizeSavedProject, validateProjectAgents } from "./projects/project-validation.js";
import { projectContext } from "./projects/context.js";
import { assertAgentsExist } from "./agent-references.js";
import { validContextPath } from "./context-files.js";
import { addRegularContextFiles } from "./context-file-reader.js";

export class ProjectFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(root: string, private readonly agentExists: (id: string) => Promise<boolean>) {
    super(root);
    this.directory = join(this.root, "projects");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }

  list(): Promise<SavedProject[]> {
    return this.queued(async () => (await this.listJsonFolders(this.directory, "project.json", normalizeSavedProject)).sort(compareByCreatedAtThenName));
  }

  async create(input: unknown): Promise<SavedProject> {
    const { type, name, ...rest } = normalizeProject(input);
    return this.queued(async () => {
      const project: Project = { type, name, createdAt: new Date().toISOString(), ...rest, agents: [], contextFiles: [] };
      const id = await this.createUniqueFolder(this.directory, nameSlug(name, "project"), {
        "project.json": json(project),
        "context.md": projectContext(project),
        "agents.json": json([]),
      }, ["sessions"]);
      return { ...project, id };
    });
  }

  async update(id: unknown, input: unknown): Promise<SavedProject> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const { type, name, ...rest } = normalizeProject(input);
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "project.json"), normalizeSavedProject);
      if (type !== saved.type) throw new StorageError("invalid");
      const project: Project = { type, name, createdAt: saved.createdAt, updatedAt: new Date().toISOString(), ...rest, agents: saved.agents, contextFiles: saved.contextFiles };
      await this.replaceFiles(this.directory, folder, { "project.json": json(project), "context.md": projectContext(project) });
      return { ...project, id };
    });
  }

  async setAgents(id: unknown, agentIds: unknown): Promise<SavedProject> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const agents = validateProjectAgents(agentIds);
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "project.json"), normalizeSavedProject);
      await assertAgentsExist(agents, this.agentExists, new Set(saved.agents));
      const project: Project = { ...saved, agents, updatedAt: new Date().toISOString() };
      // Always write the update without reading the file again to compare it.
      await this.replaceFiles(this.directory, folder, { "project.json": json(project) }, { "project.json": undefined });
      return { ...project, id };
    });
  }

  delete(id: unknown): Promise<void> {
    return this.deleteItem(this.directory, id);
  }

  private changeContextFiles(id: unknown, change: (paths: string[]) => Promise<string[]>): Promise<SavedProject> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "project.json"), normalizeSavedProject);
      const contextFiles = await change(saved.contextFiles);
      if (JSON.stringify(contextFiles) === JSON.stringify(saved.contextFiles)) return { ...saved, id };
      const project = { ...saved, contextFiles, updatedAt: new Date().toISOString() };
      await this.replaceFiles(this.directory, folder, { "project.json": json(project) });
      return { ...project, id };
    });
  }

  addContextFiles(id: unknown, selected: string[]): Promise<SavedProject> {
    return this.changeContextFiles(id, (paths) => addRegularContextFiles(paths, selected));
  }

  removeContextFile(id: unknown, path: unknown): Promise<SavedProject> {
    if (!validContextPath(path)) throw new StorageError("invalid");
    return this.changeContextFiles(id, async (paths) => paths.filter((item) => item !== path));
  }
}
