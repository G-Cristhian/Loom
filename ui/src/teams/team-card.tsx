import {
  ArrowRight,
  Compass,
  GraduationCap,
  Layers,
  Pencil,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { CoverId } from "../../../src/agents/agent-covers.js";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { ItemType } from "../../../src/item-types.js";
import type { SavedTeam, TeamInput } from "../../../src/teams/team.js";
import { S } from "../../../src/strings";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { coverUrl } from "../lib/covers";
import { cn } from "../lib/utils";
import { AgentStack } from "../projects/project-card";

export const TEAM_ICONS: Record<ItemType, LucideIcon> = {
  code: Layers,
  academic: GraduationCap,
  research: Compass,
  writing: Pencil,
  other: Users,
};
const TYPE_COVERS: Record<ItemType, CoverId> = {
  code: "glacier-passage",
  academic: "university-courtyard",
  research: "canyon-sunrise",
  writing: "garden-bridge",
  other: "karst-river",
};

export function teamCover({
  type,
  cover,
}: {
  type: ItemType | "";
  cover?: TeamInput["cover"];
}): CoverId {
  return cover || TYPE_COVERS[type || "other"];
}

export function TeamCover({
  team,
  className,
}: {
  team: Parameters<typeof teamCover>[0];
  className?: string;
}) {
  return (
    <img
      className={cn("project-cover", className)}
      src={coverUrl(teamCover(team))}
      alt=""
      draggable={false}
    />
  );
}

export function TeamCard({ team, agents }: { team: SavedTeam; agents: SavedAgent[] }) {
  const Icon = TEAM_ICONS[team.type];
  const description = team.description.trim();
  return (
    <Card className="library-card project-card team-card">
      <TeamCover team={team} />
      <div className="project-card-head">
        <span className="row-icon" aria-hidden="true">
          <Icon />
        </span>
        <div>
          <h3>{team.name}</h3>
          <Badge>{S.types[team.type]}</Badge>
        </div>
      </div>
      <p className={cn("project-card-text line-clamp-2", !description && "hint")}>
        {description || S.teams.list.noDescription}
      </p>
      <div className="project-card-foot">
        <span className="team-card-members">
          {agents.length > 0 && <AgentStack agents={agents} />}
          {S.teams.list.count(team.members.length)}
        </span>
        <ArrowRight aria-hidden="true" />
      </div>
    </Card>
  );
}
