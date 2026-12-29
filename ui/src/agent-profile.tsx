import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { TestsPanel } from "./agent-tests/tests-panel";
import { useLayoutEffect, useRef, useState } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedProject } from "../../src/projects/project.js";
import type { SavedTeam } from "../../src/teams/team.js";
import { MEMORY_CATEGORIES, modelLabel } from "../../src/agents/agent-data.js";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Breadcrumb, CheckRow, Hint, ProfileCard, ProfileHeader } from "./shared";
import { harnessToConfig } from "../../src/agents/harness-config.js";
import { cn } from "./lib/utils";
import { agentPath, newSessionPath, projectPath, teamPath } from "./lib/hash-router";
import { RecentSessions } from "./sessions/recent-sessions";
import { isSessionBackend } from "../../src/sessions/session";
import { addContextFiles, removeContextFile } from "./lib/agent-store";
import { ContextFileList } from "./context-file-list";
import { KnowledgeBase } from "./knowledge-base";
import { AgentMemoryEditor } from "./agent-memory-editor";
import { ExportAgents } from "./transfer/export-agents";
import { AgentVersionHistory } from "./agent-version-history";
import { ImportedBanner } from "./transfer/imported-banner";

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

function AssignedProjects({ projects, loading, loadError }: { projects: SavedProject[]; loading: boolean; loadError: boolean }) {
  if (loading) return <Hint>{S.profile.assignmentsLoading}</Hint>;
  if (loadError) return <Hint error>{S.profile.assignmentsLoadError}</Hint>;
  if (!projects.length) return <Hint>{S.profile.assignmentNote}</Hint>;
  return <ul>{projects.map((project) => <li key={project.id} className="tool-row">
    <a href={projectPath(project.id)} className="profile-text underline">{project.name}</a>
  </li>)}</ul>;
}

function AgentTeams({ agentId, teams, loading, loadError }: { agentId: string; teams: SavedTeam[]; loading: boolean; loadError: boolean }) {
  if (loading) return <Hint>{S.profile.teamsLoading}</Hint>;
  if (loadError) return <Hint error>{S.teams.loadError}</Hint>;
  const memberships = teams.flatMap((team) => {
    const member = team.members.find((item) => item.agentSlug === agentId);
    return member ? [{ team, role: member.roleLabel }] : [];
  });
  if (!memberships.length) return <Hint>{S.profile.teamsNote}</Hint>;
  return <ul>{memberships.map(({ team, role }) => <li key={team.id} className="tool-row"><div className="profile-tool-heading">
    <a href={teamPath(team.id)} className="profile-text underline">{team.name}</a><span className="profile-text">{role}</span>
  </div></li>)}</ul>;
}

export function AgentProfile({ agent, projects, projectsLoading, projectsLoadError, teams, teamsLoading, teamsLoadError, onDelete, onSaved, onDirtyChange }: {
  onDirtyChange?: (dirty: boolean) => void;
  agent: SavedAgent; projects: SavedProject[]; projectsLoading: boolean; projectsLoadError: boolean;
  teams: SavedTeam[]; teamsLoading: boolean; teamsLoadError: boolean; onDelete: () => void; onSaved: (saved: SavedAgent) => void;
}) {
  const { identity, tools } = agent;
  const assignedProjects = projects.filter((project) => project.agents.includes(agent.id));
  const permissions = S.tools.permissions;
  const prompt = harnessToConfig(agent.harness);
  const toolRows = [
    { name: S.tools.names.github, permission: tools.github.enabled ? permissions[tools.github.permission] : permissions.none },
    { name: S.tools.names.canvas, permission: tools.canvas.enabled ? permissions.read : permissions.none },
    { name: S.tools.names.files, permission: tools.files.enabled ? permissions.write : permissions.none, detail: tools.files.directory },
    { name: S.tools.names.web, permission: tools.web.enabled ? permissions.read : permissions.none },
    { name: S.tools.names.terminal, permission: permissions[tools.terminal.permission],
      detail: agent.backend.id !== "codex" && tools.terminal.permission === "allowed" ? tools.terminal.allowedCommands : undefined },
  ];
  return <div className="item-detail agent-profile">
    <Breadcrumb name={identity.name} href="#/agents" label={S.profile.agents} />
    <ProfileHeader title={identity.name} badge={modelLabel(agent.backend)}
      marker={<span className="agent-dot" data-color={identity.color} aria-hidden="true" />}
      startHref={isSessionBackend(agent.backend.id) ? newSessionPath("agent", agent.id) : undefined}
      editHref={agentPath(agent.id, true)} editLabel={S.common.editAgent} deleteLabel={S.common.deleteAgent} onDelete={onDelete}>
      <p className="description">{identity.role || S.library.noRole}</p>
      <Hint>{S.profile.lastUpdated}{" "}<time dateTime={agent.updatedAt}>
        {new Date(agent.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
      </time></Hint>
      <Hint className="mono" aria-label={S.profile.folder}>{agent.folder}</Hint>
    </ProfileHeader>
    <ImportedBanner imported={agent.imported} contextFiles={agent.contextFiles} />
    <ExportAgents agentId={agent.id} />
    <AgentVersionHistory key={agent.id} agent={agent} onSaved={onSaved} />
    <Tabs defaultValue="overview"><TabsList aria-label={S.agentTests.navigation}><TabsTrigger value="overview">{S.agentTests.overview}</TabsTrigger><TabsTrigger value="tests">{S.agentTests.title}</TabsTrigger></TabsList>
    <TabsContent value="overview"><div className="profile-grid">
      <ProfileCard title={S.builder.sections.harness}><PromptPreview prompt={prompt} /></ProfileCard>
      <ProfileCard title={S.builder.sections.memory}>
        <CheckRow label={S.memory.enabled} checked={agent.memory.enabled} disabled />
        <div className="toggle-list">{MEMORY_CATEGORIES.map((key) =>
          <CheckRow key={key} label={S.memory.categories[key]} checked={agent.memory.categories[key]} disabled />
        )}</div>
        {agent.memory.seed && <div><h3>{S.memory.seed}</h3><p className="profile-text">{agent.memory.seed}</p></div>}
        {agent.memory.enabled ? <AgentMemoryEditor key={agent.id} id={agent.id} onDirtyChange={onDirtyChange} /> : <>
          <Hint>{S.memory.off}</Hint>
          <a className="underline" href={agentPath(agent.id, true)}>{S.memory.edit}</a>
        </>}
      </ProfileCard>
      <ProfileCard title={S.contextFiles.title}><ContextFileList scope="agent" id={agent.id} paths={agent.contextFiles}
        onAdd={async () => onSaved(await addContextFiles(agent.id))}
        onRemove={async (path) => onSaved(await removeContextFile(agent.id, path))} /></ProfileCard>
      <ProfileCard title={S.knowledgeBase.title}><KnowledgeBase agent={agent} onSaved={onSaved} /></ProfileCard>
      <ProfileCard title={S.builder.sections.skills}>
        {agent.skills.length ? <ul className="profile-tags">{agent.skills.map((skill) => <li key={skill}><Badge>{S.skills.names[skill]}</Badge></li>)}</ul>
          : <Hint>{S.skills.empty}</Hint>}
      </ProfileCard>
      <ProfileCard title={S.builder.sections.tools}>
        {tools.custom.length > 0 && <p role="note" className="hint rounded-md border p-3">{S.tools.custom.profileWarning}</p>}
        <ul>{toolRows.map(({ name, permission, detail }) => <li key={name} className="tool-row">
          <div className="profile-tool-heading"><span>{name}</span><Badge>{permission}</Badge></div>
          {detail && <Hint className="profile-text">{detail}</Hint>}
        </li>)}</ul>
        {tools.custom.length > 0 && <div><h3>{S.tools.custom.title}</h3><ul>{tools.custom.map((tool) => <li key={tool.id} className="tool-row profile-tool-heading">
          <span>{tool.name}</span><Badge>{S.tools.custom.types[tool.type]}</Badge>
        </li>)}</ul></div>}
      </ProfileCard>
      <ProfileCard title={S.profile.assignedTo} wide>
        <AssignedProjects projects={assignedProjects} loading={projectsLoading} loadError={projectsLoadError} />
      </ProfileCard>
      <ProfileCard title={S.nav.teams}>
        <AgentTeams agentId={agent.id} teams={teams} loading={teamsLoading} loadError={teamsLoadError} />
      </ProfileCard>
      <RecentSessions matches={(session) => session.agentId === agent.id} empty={S.profile.noSessions} />
    </div></TabsContent><TabsContent value="tests"><TestsPanel key={agent.id} agent={agent} /></TabsContent></Tabs>
  </div>;
}
