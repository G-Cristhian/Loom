import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import { StorageError } from "./storage-result.js";
import type { Project, SavedProject } from "./projects/project.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { normalizeProject, normalizeSavedProject } from "./projects/project-validation.js";
import { projectContext } from "./projects/context.js";

export class ProjectFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(root: string) {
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
      const project: Project = { type, name, createdAt: new Date().toISOString(), ...rest };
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
      const project: Project = { type, name, createdAt: saved.createdAt, updatedAt: new Date().toISOString(), ...rest };
      await this.replaceFiles(this.directory, folder, { "project.json": json(project), "context.md": projectContext(project) });
      return { ...project, id };
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(() => this.removeFolder(this.directory, id));
  }
}
