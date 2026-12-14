import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import type { SavedTeam, Team, TeamMember } from "./teams/team.js";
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

  private async assertAgentsExist(members: TeamMember[], kept = new Set<string>()): Promise<void> {
    const agents = await Promise.all(members.map(({ agentSlug }) => kept.has(agentSlug) || this.agentExists(agentSlug)));
    if (agents.some((exists) => !exists)) throw new StorageError("invalid");
  }

  async create(input: unknown): Promise<SavedTeam> {
    const normalized = normalizeTeam(input);
    return this.queued(async () => {
      await this.assertAgentsExist(normalized.members);
      const team: Team = { ...normalized, createdAt: new Date().toISOString() };
      const id = await this.createUniqueFolder(this.directory, nameSlug(team.name, "team"), { "team.json": json(team) });
      return { ...team, id };
    });
  }

  async update(id: unknown, input: unknown): Promise<SavedTeam> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const normalized = normalizeTeam(input);
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "team.json"), normalizeSavedTeam);
      const kept = new Set(saved.members.map(({ agentSlug }) => agentSlug));
      await this.assertAgentsExist(normalized.members, kept);
      const team: Team = { ...normalized, createdAt: saved.createdAt, updatedAt: new Date().toISOString() };
      // Always write the update without reading the file again to compare it.
      await this.replaceFiles(this.directory, folder, { "team.json": json(team) }, { "team.json": undefined });
      return { ...team, id };
    });
  }

  delete(id: unknown): Promise<void> {
    return this.deleteItem(this.directory, id);
  }
}
