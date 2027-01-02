import {
  Bot,
  BookOpen,
  ChartNoAxesColumnIncreasing,
  CodeXml,
  Database,
  Feather,
  FileText,
  FlaskConical,
  MessageSquare,
  Telescope,
  type LucideIcon,
} from "lucide-react";
import { modelLabel, type AgentIcon } from "../../src/agents/agent-data.js";
import { coverFor } from "../../src/agents/agent-covers.js";
import type { AgentDraft } from "../../src/agents/agent.js";
import { S } from "../../src/strings";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { Hint } from "./shared";
import { cn } from "./lib/utils";
import { coverUrl } from "./lib/covers";

export const AGENT_ICON_COMPONENTS: Record<AgentIcon, LucideIcon> = {
  bot: Bot,
  chart: ChartNoAxesColumnIncreasing,
  code: CodeXml,
  feather: Feather,
  telescope: Telescope,
  database: Database,
  flask: FlaskConical,
  book: BookOpen,
  message: MessageSquare,
  file: FileText,
};

type Identity = AgentDraft["identity"];

export function AgentIconTile({
  identity,
  className,
}: {
  identity?: Pick<Identity, "color" | "icon">;
  className?: string;
}) {
  const Icon = AGENT_ICON_COMPONENTS[identity?.icon ?? "bot"];
  return (
    <span className={cn("agent-icon", className)} data-color={identity?.color} aria-hidden="true">
      <Icon />
    </span>
  );
}

export function AgentCoverImage({ identity }: { identity: Pick<Identity, "color" | "cover"> }) {
  return (
    <img className="agent-cover" src={coverUrl(coverFor(identity))} alt="" draggable={false} />
  );
}

export function AgentCard({
  agent,
  imported = false,
}: {
  agent: Pick<AgentDraft, "identity" | "backend">;
  imported?: boolean;
}) {
  const { identity } = agent;
  return (
    <Card className="library-card agent-card">
      <AgentCoverImage identity={identity} />
      <AgentIconTile identity={identity} />
      <div className="agent-card-text">
        <h3>{identity.name}</h3>
        <p className="agent-card-role line-clamp-2">{identity.role || S.library.noRole}</p>
        {identity.description && <Hint className="line-clamp-2">{identity.description}</Hint>}
      </div>
      <div className="agent-card-badges">
        <Badge>{modelLabel(agent.backend)}</Badge>
        {imported && <Badge>{S.transfer.imported}</Badge>}
      </div>
    </Card>
  );
}
