import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import { StorageError } from "./storage-result.js";
import type { Project, SavedProject } from "./projects/project.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import {
  normalizeProject,
  normalizeSavedProject,
  validateProjectAgents,
} from "./projects/project-validation.js";
import { projectContext } from "./projects/context.js";
import { assertAgentsExist } from "./agent-references.js";
import { validateContextFiles } from "./context-files.js";

export class ProjectFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(
    root: string,
    private readonly agentExists: (id: string) => Promise<boolean>,
  ) {
    super(root);
    this.directory = join(this.root, "projects");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }

  list(): Promise<SavedProject[]> {
    return this.queued(async () =>
      (await this.listJsonFolders(this.directory, "project.json", normalizeSavedProject)).sort(
        compareByCreatedAtThenName,
      ),
    );
  }

  get(id: unknown): Promise<SavedProject | undefined> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = join(this.directory, id);
      if (!(await this.stat(folder))) return undefined;
      return { ...(await this.readJson(join(folder, "project.json"), normalizeSavedProject)), id };
    });
  }

  async create(input: unknown, browser = false): Promise<SavedProject> {
    if (
      browser &&
      input &&
      typeof input === "object" &&
      ((input as Record<string, unknown>).localPath ||
        ((input as Record<string, unknown>).contextFiles !== undefined &&
          JSON.stringify((input as Record<string, unknown>).contextFiles) !== "[]"))
    )
      throw new StorageError("desktopOnly");
    const { type, name, ...rest } = normalizeProject(input);
    return this.queued(async () => {
      const project: Project = {
        type,
        name,
        createdAt: new Date().toISOString(),
        ...rest,
        agents: [],
        contextFiles: [],
      };
      const id = await this.createUniqueFolder(
        this.directory,
        nameSlug(name, "project"),
        {
          "project.json": json(project),
          "context.md": projectContext(project),
          "agents.json": json([]),
        },
        ["sessions"],
      );
      return { ...project, id };
    });
  }

  async update(id: unknown, input: unknown, browser = false): Promise<SavedProject> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const { type, name, ...rest } = normalizeProject(input);
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "project.json"), normalizeSavedProject);
      if (browser) {
        const raw = input as Record<string, unknown>;
        if (
          (rest.localPath ?? "") !== (saved.localPath ?? "") ||
          (Object.hasOwn(raw, "contextFiles") &&
            JSON.stringify(raw.contextFiles) !== JSON.stringify(saved.contextFiles))
        )
          throw new StorageError("desktopOnly");
      }
      if (type !== saved.type) throw new StorageError("invalid");
      const project: Project = {
        type,
        name,
        createdAt: saved.createdAt,
        updatedAt: new Date().toISOString(),
        ...rest,
        agents: saved.agents,
        contextFiles: saved.contextFiles,
      };
      await this.replaceFiles(this.directory, folder, {
        "project.json": json(project),
        "context.md": projectContext(project),
      });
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
      await this.replaceFiles(
        this.directory,
        folder,
        { "project.json": json(project) },
        { "project.json": undefined },
      );
      return { ...project, id };
    });
  }

  delete(id: unknown): Promise<void> {
    return this.deleteItem(this.directory, id);
  }

  updateContextFiles(
    id: unknown,
    change: (paths: string[]) => Promise<string[]>,
  ): Promise<SavedProject> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "project.json"), normalizeSavedProject);
      const contextFiles = validateContextFiles(await change([...saved.contextFiles]));
      if (JSON.stringify(contextFiles) === JSON.stringify(saved.contextFiles))
        return { ...saved, id };
      const project = { ...saved, contextFiles, updatedAt: new Date().toISOString() };
      await this.replaceFiles(this.directory, folder, { "project.json": json(project) });
      return { ...project, id };
    });
  }
}
