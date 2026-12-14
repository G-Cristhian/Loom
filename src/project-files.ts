import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SafeDirectory, TEMP_PREFIX, json } from "./safe-directory.js";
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
      const path = join(folder, "project.json");
      let saved: Project;
      try {
        if (!(await this.stat(path))?.isFile()) throw new StorageError("invalid");
        saved = normalizeSavedProject(JSON.parse(await fs.readFile(path, "utf8")));
      } catch { throw new StorageError("invalid"); }
      if (type !== saved.type) throw new StorageError("invalid");
      const project: Project = { type, name, createdAt: saved.createdAt, updatedAt: new Date().toISOString(), ...rest };
      const pending: [string, string][] = [];
      try {
        for (const [file, content] of Object.entries({ "project.json": json(project), "context.md": projectContext(project) })) {
          const destination = join(folder, file);
          const info = await this.stat(destination);
          if (info && !info.isFile()) throw new StorageError("storage");
          const temporary = join(folder, `${TEMP_PREFIX}${randomUUID()}`);
          await this.stat(temporary);
          pending.push([temporary, destination]);
          await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
        }
        // Stage both files before replacing either original. Each rename is atomic.
        for (const [temporary, destination] of pending) {
          await this.stat(temporary);
          await this.stat(destination);
          await fs.rename(temporary, destination);
        }
      } finally {
        await Promise.all(pending.map(([temporary]) => this.remove(temporary)));
      }
      return { ...project, id };
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const info = await this.stat(folder);
      if (!info) throw new StorageError("invalid");
      if (!info.isDirectory()) throw new StorageError("storage");
      const temporary = join(this.directory, `${TEMP_PREFIX}${randomUUID()}`);
      await this.stat(temporary);
      await fs.rename(folder, temporary);
      // Startup sweeps any leftover folder if removal is interrupted.
      try { await this.remove(temporary); } catch { /* Best effort after hiding the project. */ }
    });
  }
}
