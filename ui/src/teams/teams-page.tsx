import { useMemo } from "react";
import { Plus, Users } from "lucide-react";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { SavedTeam } from "../../../src/teams/team.js";
import { S } from "../../../src/strings";
import { AgentIconTile } from "../agent-card";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { NEW_TEAM_ROUTE, agentPath, teamPath } from "../lib/hash-router";
import { EmptyState, Hint, LibraryLink } from "../shared";
import { TeamCard } from "./team-card";

const text = S.teams.list;

function MembersTable({ teams, agents }: { teams: SavedTeam[]; agents: SavedAgent[] }) {
  const rows = agents
    .map((agent) => ({
      agent,
      teams: teams.filter((team) => team.members.some((member) => member.agentSlug === agent.id)),
    }))
    .filter((row) => row.teams.length > 0);
  if (!rows.length) return <Hint>{text.noMembers}</Hint>;
  return (
    <Card className="team-table-card">
      <table className="team-table">
        <thead>
          <tr>
            <th scope="col">{text.member}</th>
            <th scope="col">{text.specialty}</th>
            <th scope="col">{S.nav.teams}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ agent, teams: memberOf }) => (
            <tr key={agent.id}>
              <td>
                <a className="team-table-member" href={agentPath(agent.id)}>
                  <AgentIconTile identity={agent.identity} />
                  {agent.identity.name}
                </a>
              </td>
              <td>{agent.identity.role || <span className="hint">{S.library.noRole}</span>}</td>
              <td>
                <span className="team-table-teams">
                  {memberOf.map((team) => (
                    <a key={team.id} href={teamPath(team.id)}>
                      <Badge>{team.name}</Badge>
                    </a>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function TeamsPage({
  teams,
  agents,
  loading,
  loadError,
  agentsLoading,
  agentsError,
}: {
  teams: SavedTeam[];
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  agentsLoading: boolean;
  agentsError: boolean;
}) {
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const create = (
    <Button asChild>
      <a href={NEW_TEAM_ROUTE}>
        <Plus aria-hidden="true" />
        {S.home.newTeam}
      </a>
    </Button>
  );
  return (
    <section aria-labelledby="teams-title" className="projects-page">
      <div className="page-head">
        <div>
          <h1 id="teams-title">{S.nav.teams}</h1>
          {teams.length > 0 && <p className="description">{S.teams.saved}</p>}
        </div>
        {(teams.length > 0 || loadError) && create}
      </div>
      {teams.length > 0 ? (
        <>
          <ul className="project-cards team-cards">
            {teams.map((team) => (
              <li key={team.id}>
                <LibraryLink href={teamPath(team.id)}>
                  <TeamCard
                    team={team}
                    agents={team.members.flatMap(
                      (member) => agentsById.get(member.agentSlug) ?? [],
                    )}
                  />
                </LibraryLink>
              </li>
            ))}
          </ul>
          <section aria-labelledby="team-members-title" className="team-members-section">
            <h2 id="team-members-title">{text.membersTitle}</h2>
            {agentsLoading ? (
              <Hint>{S.library.loading}</Hint>
            ) : agentsError ? (
              <Hint>{S.teams.detail.namesLoadError}</Hint>
            ) : (
              <MembersTable teams={teams} agents={agents} />
            )}
          </section>
        </>
      ) : loading ? (
        <Hint>{text.loading}</Hint>
      ) : (
        !loadError && (
          <EmptyState className="projects-empty">
            <Users aria-hidden="true" className="empty-icon" />
            <h2>{S.home.noTeams}</h2>
            <p>{text.emptyHint}</p>
            {create}
          </EmptyState>
        )
      )}
    </section>
  );
}
