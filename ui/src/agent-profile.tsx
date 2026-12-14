import { useLayoutEffect, useRef, useState } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { MEMORY_CATEGORIES, modelLabel } from "../../src/agents/agent-data.js";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { CheckRow, Hint, ProfileCard } from "./shared";
import { harnessToConfig } from "../../src/agents/harness-config.js";
import { cn } from "./lib/utils";
import { agentPath } from "./lib/hash-router";

function PromptPreview({ prompt }: { prompt: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const element = text.current;
    if (!element) return;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      setOverflows(element.scrollHeight > lineHeight * 6 + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [prompt]);
  return <>
    <p id="agent-prompt" ref={text} className={cn("prompt-text", !expanded && "line-clamp-6")}>{prompt}</p>
    {overflows && <Button type="button" variant="outline" size="sm" className="self-start" aria-expanded={expanded}
      aria-controls="agent-prompt" onClick={() => setExpanded((value) => !value)}>{expanded ? S.profile.hidePrompt : S.profile.showPrompt}</Button>}
  </>;
}

export function AgentProfile({ agent, onDelete }: { agent: SavedAgent; onDelete: () => void }) {
  const { identity, tools } = agent;
  const permissions = S.tools.permissions;
  const prompt = harnessToConfig(agent.harness);
  const toolRows = [
    { name: S.tools.names.github, permission: tools.github.enabled ? permissions[tools.github.permission] : permissions.none },
    { name: S.tools.names.canvas, permission: tools.canvas.enabled ? permissions.read : permissions.none },
    { name: S.tools.names.files, permission: tools.files.enabled ? permissions.write : permissions.none, detail: tools.files.directory },
    { name: S.tools.names.web, permission: tools.web.enabled ? permissions.read : permissions.none },
    { name: S.tools.names.terminal, permission: permissions[tools.terminal.permission],
      detail: tools.terminal.permission === "allowed" ? tools.terminal.allowedCommands : undefined },
  ];
  return <div className="agent-profile">
    <nav aria-label={S.profile.breadcrumb} className="breadcrumb">
      <a href="#/agents">{S.profile.agents}</a><span aria-hidden="true">{S.profile.breadcrumbSeparator}</span><span>{identity.name}</span>
    </nav>
    <header className="page-head">
      <div className="profile-identity">
        <div className="profile-title"><span className="agent-dot" data-color={identity.color} aria-hidden="true" />
          <h1>{identity.name}</h1><Badge>{modelLabel(agent.backend)}</Badge></div>
        <p className="description">{identity.role || S.library.noRole}</p>
        <Hint>{S.profile.lastUpdated}{" "}<time dateTime={agent.updatedAt}>
          {new Date(agent.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        </time></Hint>
        <Hint className="mono" aria-label={S.profile.folder}>{agent.folder}</Hint>
      </div>
      <div className="button-row">
        <Button asChild variant="outline"><a href={agentPath(agent.id, true)}>{S.profile.edit}</a></Button>
        <Button type="button" variant="destructive" onClick={onDelete}>{S.profile.delete}</Button>
      </div>
    </header>
    <div className="profile-grid">
      <ProfileCard title={S.builder.sections.harness}><PromptPreview prompt={prompt} /></ProfileCard>
      <ProfileCard title={S.builder.sections.memory}>
        <div className="toggle-list">{MEMORY_CATEGORIES.map((key) =>
          <CheckRow key={key} label={S.memory.categories[key]} checked={agent.memory.categories[key]} disabled />
        )}</div>
        {agent.memory.seed && <div><h3>{S.memory.seed}</h3><p className="profile-text">{agent.memory.seed}</p></div>}
      </ProfileCard>
      <ProfileCard title={S.builder.sections.skills}>
        {agent.skills.length ? <ul className="profile-tags">{agent.skills.map((skill) => <li key={skill}><Badge>{S.skills.names[skill]}</Badge></li>)}</ul>
          : <Hint>{S.skills.empty}</Hint>}
      </ProfileCard>
      <ProfileCard title={S.builder.sections.tools}>
        <ul>{toolRows.map(({ name, permission, detail }) => <li key={name} className="tool-row">
          <div className="profile-tool-heading"><span>{name}</span><Badge>{permission}</Badge></div>
          {detail && <Hint className="profile-text">{detail}</Hint>}
        </li>)}</ul>
      </ProfileCard>
      <ProfileCard title={S.profile.assignedTo} wide><Hint>{S.profile.assignmentNote}</Hint></ProfileCard>
    </div>
  </div>;
}
