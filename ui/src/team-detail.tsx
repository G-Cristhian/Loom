import { useEffect, useMemo, useState } from "react";
import { ArrowRight, ListTodo, Pencil, Trash2, UserPlus } from "lucide-react";
import type { SavedProject } from "../../src/projects/project";
import type { SavedAgent } from "../../src/agents/agent.js";
import { MAX_TEAM_MEMBERS, type SavedTeam, type TeamMember } from "../../src/teams/team.js";
import { runnableMembers, teamLead } from "../../src/teams/team-lead.js";
import { S } from "../../src/strings";
import { AgentCoverImage, AgentIconTile } from "./agent-card";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Textarea } from "./components/ui/textarea";
import { request } from "./lib/bridge-request";
import { NEW_AGENT_ROUTE, agentPath, sessionPath, teamPath } from "./lib/hash-router";
import { MemberName, useAgentNames } from "./member-name";
import { RowMenu, RowMenuItem } from "./row-menu";
import { Breadcrumb, Field, Hint, NativeSelect, ProfileCard, formatMediumDate } from "./shared";
import { AddMemberDialog } from "./teams/add-member-dialog";
import { TEAM_ICONS, TeamCover } from "./teams/team-card";

function TeamMembers({
  team,
  agents,
  leadId,
  loading,
  loadError,
  onAddMember,
}: {
  team: SavedTeam;
  agents: SavedAgent[];
  leadId: string | undefined;
  loading: boolean;
  loadError: boolean;
  onAddMember: (member: TeamMember) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const agentNames = useAgentNames(agents);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const memberIds = new Set(team.members.map((member) => member.agentSlug));
  const available = agents.filter((agent) => !memberIds.has(agent.id));
  const ready = !loading && !loadError;
  const full = team.members.length >= MAX_TEAM_MEMBERS;
  return (
    <section aria-label={S.teams.members}>
      <Card className="panel team-members">
        <div className="page-head">
          <h2>{S.teams.memberCount(team.members.length)}</h2>
          <Button
            type="button"
            disabled={!ready || full || !available.length}
            onClick={() => setAdding(true)}
          >
            <UserPlus aria-hidden="true" />
            {S.teams.addMember.open}
          </Button>
        </div>
        {loadError && <Hint>{S.teams.detail.namesLoadError}</Hint>}
        {ready &&
          (full ? (
            <Hint>{S.teams.memberLimit}</Hint>
          ) : !agents.length ? (
            <Hint>
              {S.teams.noAgents}{" "}
              <a className="underline" href={NEW_AGENT_ROUTE}>
                {S.home.newAgent}
              </a>
            </Hint>
          ) : (
            !available.length && <Hint>{S.teams.allAdded}</Hint>
          ))}
        {team.members.length ? (
          <ul className="member-cards">
            {team.members.map(({ agentSlug, roleLabel }) => {
              const agent = agentsById.get(agentSlug);
              return (
                <li key={agentSlug} className="member-card">
                  {agent ? (
                    <AgentCoverImage identity={agent.identity} />
                  ) : (
                    <div className="agent-cover" />
                  )}
                  <AgentIconTile identity={agent?.identity} />
                  <div className="member-card-text">
                    <div className="member-card-name">
                      <MemberName
                        as="h3"
                        slug={agentSlug}
                        agentNames={agentNames}
                        loading={loading}
                        loadError={loadError}
                      />
                      {agentSlug === leadId && <Badge>{S.teams.leadBadge}</Badge>}
                    </div>
                    <p className="member-card-role">{roleLabel}</p>
                    {agent?.identity.role && (
                      <Hint className="line-clamp-2">{agent.identity.role}</Hint>
                    )}
                    {agent?.identity.description && (
                      <p className="line-clamp-2">{agent.identity.description}</p>
                    )}
                    {agent && (
                      <a
                        className="member-card-link"
                        href={agentPath(agentSlug)}
                        aria-label={S.teams.viewProfileOf(agent.identity.name)}
                      >
                        {S.teams.viewProfile}
                        <ArrowRight aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <Hint>{S.teams.detail.empty}</Hint>
        )}
        <AddMemberDialog
          open={adding}
          onOpenChange={setAdding}
          teamName={team.name}
          agents={available}
          onAdd={onAddMember}
        />
      </Card>
    </section>
  );
}

export function TeamDetail({
  team,
  agents,
  loading,
  loadError,
  onDelete,
  onAddMember,
  projects = [],
  defaultProjectId,
  onOpen,
}: {
  team: SavedTeam;
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  onDelete: () => void;
  onAddMember: (member: TeamMember) => Promise<void>;
  projects?: SavedProject[];
  defaultProjectId?: string;
  onOpen?: (path: string) => void;
}) {
  const agentNames = useAgentNames(agents);
  const [task, setTask] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (defaultProjectId) setProjectId(defaultProjectId);
  }, [defaultProjectId]);
  const available = runnableMembers(team, agents);
  const lead = teamLead(team, available);
  const Icon = TEAM_ICONS[team.type];
  async function start() {
    if (!task.trim() || !lead || busy) return;
    setBusy(true);
    setError(false);
    try {
      const result = await request(() =>
        window.loom.teams.start(team.id, task, projectId || undefined),
      );
      if ("error" in result) {
        setError(true);
        return;
      }
      if (onOpen) onOpen(sessionPath(result.sessionId));
      else location.hash = sessionPath(result.sessionId);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="item-detail team-detail">
      <Breadcrumb name={team.name} href="#/teams" label={S.nav.teams} />
      <header className="team-banner">
        <TeamCover team={team} />
        <div className="team-banner-body">
          <span className="row-icon" aria-hidden="true">
            <Icon />
          </span>
          <div className="profile-identity">
            <div className="profile-title">
              <h1>{team.name}</h1>
              <Badge>{S.types[team.type]}</Badge>
            </div>
            <Hint>
              {S.common.created}{" "}
              <time dateTime={team.createdAt}>{formatMediumDate(team.createdAt)}</time>
            </Hint>
          </div>
          <div className="button-row">
            <Button asChild variant="outline">
              <a href={teamPath(team.id, true)}>
                <Pencil aria-hidden="true" />
                {S.teams.detail.editTitle}
              </a>
            </Button>
            <RowMenu name={team.name} variant="outline">
              <RowMenuItem danger onSelect={onDelete}>
                <Trash2 aria-hidden="true" />
                {S.teams.detail.delete}
              </RowMenuItem>
            </RowMenu>
          </div>
        </div>
      </header>
      {team.description.trim() && (
        <section aria-label={S.common.description}>
          <p className="profile-text project-description">{team.description}</p>
        </section>
      )}
      <TeamMembers
        team={team}
        agents={agents}
        leadId={(lead ?? teamLead(team, team.members))?.agentSlug}
        loading={loading}
        loadError={loadError}
        onAddMember={onAddMember}
      />
      <ProfileCard title={S.teams.taskTitle} icon={ListTodo}>
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Textarea
            aria-label={S.teams.taskTitle}
            placeholder={S.teams.taskPlaceholder}
            value={task}
            maxLength={20000}
            onChange={(event) => setTask(event.target.value)}
          />
          {lead && (
            <p>
              {S.teams.lead}: {agentNames.get(lead.agentSlug)}
            </p>
          )}
          {!loading &&
            !loadError &&
            team.members
              .filter((member) => !available.includes(member))
              .map((member) => (
                <Hint key={member.agentSlug}>
                  {S.teams.missing(agentNames.get(member.agentSlug) ?? member.agentSlug)}
                </Hint>
              ))}
          {!loading && !loadError && lead && available.length === 1 && <Hint>{S.teams.alone}</Hint>}
          {!loading && !loadError && !lead && <Hint>{S.teams.noLead}</Hint>}
          {!!projects.length && (
            <Field label={S.sessions.project}>
              <NativeSelect
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                <option value="">{S.sessions.noProject}</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}
          {error && <Hint error>{S.teams.runError}</Hint>}
          <Button
            type="submit"
            className="self-start"
            disabled={busy || loading || loadError || !lead || !task.trim()}
          >
            {S.teams.start}
          </Button>
        </form>
      </ProfileCard>
    </div>
  );
}
