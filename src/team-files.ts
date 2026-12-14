import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import type { SavedTeam, Team } from "./teams/team.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { normalizeTeam, normalizeSavedTeam } from "./teams/team-validation.js";

export class TeamFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(root: string, private readonly agentExists: (id: string) => Promise<boolean>) {
    super(root);
    this.directory = join(this.root, "teams");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }

  list(): Promise<SavedTeam[]> {
    return this.queued(async () => (await this.listJsonFolders(this.directory, "team.json", normalizeSavedTeam)).sort(compareByCreatedAtThenName));
  }

  async create(input: unknown): Promise<SavedTeam> {
    const normalized = normalizeTeam(input);
    return this.queued(async () => {
      const agents = await Promise.all(normalized.members.map(({ agentSlug }) => this.agentExists(agentSlug)));
      if (agents.some((exists) => !exists)) throw new StorageError("invalid");
      const team: Team = { ...normalized, createdAt: new Date().toISOString() };
      const id = await this.createUniqueFolder(this.directory, nameSlug(team.name, "team"), { "team.json": json(team) });
      return { ...team, id };
    });
  }

  async update(id: unknown, input: unknown): Promise<SavedTeam> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "team.json"), normalizeSavedTeam);
      const normalized = normalizeTeam(input);
      const kept = new Set(saved.members.map(({ agentSlug }) => agentSlug));
      const agents = await Promise.all(normalized.members.map(({ agentSlug }) => kept.has(agentSlug) || this.agentExists(agentSlug)));
      if (agents.some((exists) => !exists)) throw new StorageError("invalid");
      const team: Team = { ...normalized, createdAt: saved.createdAt, updatedAt: new Date().toISOString() };
      await this.replaceFiles(this.directory, folder, { "team.json": json(team) });
      return { ...team, id };
    });
  }

  async delete(id: unknown): Promise<void> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    return this.queued(() => this.removeFolder(this.directory, id));
  }
}
