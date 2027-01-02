import { useMemo } from "react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { S } from "../../src/strings";
import { agentPath } from "./lib/hash-router";
import { cn } from "./lib/utils";

export function useAgentNames(agents: SavedAgent[]) {
  return useMemo(() => new Map(agents.map((agent) => [agent.id, agent.identity.name])), [agents]);
}

export function MemberName({
  slug,
  agentNames,
  loading,
  loadError,
  linked = false,
  as = "span",
  className,
}: {
  slug: string;
  agentNames: ReadonlyMap<string, string>;
  loading: boolean;
  loadError: boolean;
  linked?: boolean;
  as?: "span" | "h3";
  className?: string;
}) {
  const name = agentNames.get(slug);
  const missing = name === undefined;
  const Tag = linked && !missing ? "a" : as;
  return (
    <Tag
      className={cn(missing && "hint", Tag === "a" && "underline", className)}
      href={Tag === "a" ? agentPath(slug) : undefined}
    >
      {name ?? (loading || loadError ? slug : S.teams.detail.deleted)}
    </Tag>
  );
}
