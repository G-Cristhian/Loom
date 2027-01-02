import { join } from "node:path";
import { SafeDirectory, json } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import { nameSlug, validSlugId } from "./text-validation.js";
import type { SavedTeam, Team } from "./teams/team.js";
import { assertAgentsExist } from "./agent-references.js";
import { compareByCreatedAtThenName } from "./saved-items.js";
import { normalizeTeam, normalizeSavedTeam } from "./teams/team-validation.js";

function memberIds(members: Team["members"]): string[] {
  return members.map(({ agentSlug }) => agentSlug);
}

export class TeamFileStore extends SafeDirectory {
  private readonly directory: string;

  constructor(
    root: string,
    private readonly agentExists: (id: string) => Promise<boolean>,
  ) {
    super(root);
    this.directory = join(this.root, "teams");
  }

  async initialize(): Promise<void> {
    await this.initializeDirectory(this.directory);
  }

  list(): Promise<SavedTeam[]> {
    return this.queued(async () =>
      (await this.listJsonFolders(this.directory, "team.json", normalizeSavedTeam)).sort(
        compareByCreatedAtThenName,
      ),
    );
  }

  async create(input: unknown): Promise<SavedTeam> {
    const normalized = normalizeTeam(input);
    return this.queued(async () => {
      await assertAgentsExist(memberIds(normalized.members), this.agentExists);
      const team: Team = { ...normalized, createdAt: new Date().toISOString() };
      const id = await this.createUniqueFolder(this.directory, nameSlug(team.name, "team"), {
        "team.json": json(team),
      });
      return { ...team, id };
    });
  }

  async update(id: unknown, input: unknown): Promise<SavedTeam> {
    if (!validSlugId(id)) throw new StorageError("invalid");
    const normalized = normalizeTeam(input);
    return this.queued(async () => {
      const folder = join(this.directory, id);
      const saved = await this.readJson(join(folder, "team.json"), normalizeSavedTeam);
      const kept = new Set(memberIds(saved.members));
      await assertAgentsExist(memberIds(normalized.members), this.agentExists, kept);
      const team: Team = {
        ...normalized,
        createdAt: saved.createdAt,
        updatedAt: new Date().toISOString(),
      };
      await this.replaceFiles(
        this.directory,
        folder,
        { "team.json": json(team) },
        { "team.json": undefined },
      );
      return { ...team, id };
    });
  }

  delete(id: unknown): Promise<void> {
    return this.deleteItem(this.directory, id);
  }
}
