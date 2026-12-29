import type { CoverId } from "../agents/agent-covers.js";
import type { ItemType } from "../item-types.js";

export const MAX_TEAM_MEMBERS = 50;
export interface TeamMember { agentSlug: string; roleLabel: string }
export interface TeamInput {
  name: string;
  type: ItemType;
  description?: string;
  members: TeamMember[];
  leadAgentId?: string;
  /** Built-in cover art. Without one, the cover follows the team's type. */
  cover?: CoverId;
}
export type Team = TeamInput & { description: string; createdAt: string; updatedAt?: string };
export type SavedTeam = Team & { id: string };
