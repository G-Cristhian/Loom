import {
  Clock,
  CodeXml,
  GraduationCap,
  LayoutGrid,
  Pencil,
  Search,
  type LucideIcon,
} from "lucide-react";
import type { CoverId } from "../../../src/agents/agent-covers.js";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { ProjectInput, ProjectType } from "../../../src/projects/project.js";
import { S } from "../../../src/strings";
import { AgentIconTile } from "../agent-card";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { coverUrl } from "../lib/covers";
import { ago } from "../lib/relative-time";
import { cn } from "../lib/utils";
import { Hint } from "../shared";

export const PROJECT_ICONS: Record<ProjectType, LucideIcon> = {
  code: CodeXml,
  academic: GraduationCap,
  research: Search,
  writing: Pencil,
  other: LayoutGrid,
};
const PROJECT_COVERS: Record<ProjectType, CoverId> = {
  code: "mirror-lake",
  academic: "fire-lookout",
  research: "spiral-galaxy",
  writing: "dune-caravan",
  other: "lone-oak",
};
const SHOWN_AGENTS = 3;

export function ProjectCover({ type, className }: { type: ProjectType; className?: string }) {
  return (
    <img
      className={cn("project-cover", className)}
      src={coverUrl(PROJECT_COVERS[type])}
      alt=""
      draggable={false}
    />
  );
}

export function projectSummary({ description, question, brief }: Partial<ProjectInput>): string {
  return [description, question, brief].map((text) => text?.trim()).find(Boolean) ?? "";
}

export function AgentStack({ agents }: { agents: SavedAgent[] }) {
  if (!agents.length) return <Hint>{S.projects.list.noAgents}</Hint>;
  return (
    <span
      className="agent-stack"
      role="img"
      aria-label={agents.map((agent) => agent.identity.name).join(", ")}
    >
      {agents.slice(0, SHOWN_AGENTS).map((agent) => (
        <AgentIconTile key={agent.id} identity={agent.identity} />
      ))}
      {agents.length > SHOWN_AGENTS && (
        <span className="agent-stack-more" aria-hidden="true">
          {S.projects.list.more(agents.length - SHOWN_AGENTS)}
        </span>
      )}
    </span>
  );
}

export function ProjectCard({
  project,
  agents,
  activity,
}: {
  project: ProjectInput;
  agents?: SavedAgent[];
  activity?: string;
}) {
  const Icon = PROJECT_ICONS[project.type];
  const summary = projectSummary(project);
  return (
    <Card className="library-card project-card">
      <ProjectCover type={project.type} />
      <div className="project-card-head">
        <span className="row-icon" aria-hidden="true">
          <Icon />
        </span>
        <div>
          <h3>{project.name.trim() || S.projects.untitled}</h3>
          <Badge>{S.types[project.type]}</Badge>
        </div>
      </div>
      <p className={cn("project-card-text line-clamp-2", !summary && "hint")}>
        {summary || S.projects.list.noDescription}
      </p>
      {agents && activity && (
        <div className="project-card-foot">
          <AgentStack agents={agents} />
          <span className="with-icon">
            <Clock aria-hidden="true" />
            {S.projects.list.lastActivity(ago(activity))}
          </span>
        </div>
      )}
    </Card>
  );
}
