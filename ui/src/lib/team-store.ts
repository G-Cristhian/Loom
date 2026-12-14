import type { TeamInput, SavedTeam } from "../../../src/teams/team.js";
import { request } from "./bridge-request";

export function listTeams(): Promise<SavedTeam[]> {
  return request(() => window.loom.teams.list());
}

export function createTeam(input: TeamInput): Promise<SavedTeam> {
  return request(() => window.loom.teams.create(input));
}

export function updateTeam(id: string, input: TeamInput): Promise<SavedTeam> {
  return request(() => window.loom.teams.update(id, input));
}

export function deleteTeam(id: string): Promise<void> {
  return request(() => window.loom.teams.delete(id));
}
