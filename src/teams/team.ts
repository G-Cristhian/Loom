import type { ItemType } from "../item-types.js";

export const MAX_TEAM_MEMBERS = 50;
export interface TeamMember { agentSlug: string; roleLabel: string }
export interface TeamInput {
  name: string;
  type: ItemType;
  description?: string;
  members: TeamMember[];
  leadAgentId?: string;
}
export type Team = TeamInput & { description: string; createdAt: string; updatedAt?: string };
export type SavedTeam = Team & { id: string };
