import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedTeam } from "../../src/teams/team.js";
import { Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { MemberName, useAgentNames } from "./member-name";
import { teamPath } from "./lib/hash-router";

export function TeamDetail({ team, agents, loading, loadError, onDelete }: {
  team: SavedTeam; agents: SavedAgent[]; loading: boolean; loadError: boolean; onDelete: () => void;
}) {
  const agentNames = useAgentNames(agents);
  return <div className="item-detail">
    <Breadcrumb name={team.name} href="#/teams" label={S.nav.teams} />
    <ProfileHeader title={team.name} badge={S.types[team.type]} createdAt={team.createdAt}
      editHref={teamPath(team.id, true)} onDelete={onDelete} />
    <div className="profile-grid">
      {team.description.trim() && <ProfileCard title={S.common.description}>
        <p className="profile-text">{team.description}</p>
      </ProfileCard>}
      <ProfileCard title={S.teams.members} wide>
        {loadError && <Hint>{S.teams.detail.namesLoadError}</Hint>}
        {team.members.length ? <ul>
          {team.members.map(({ agentSlug, roleLabel }) => <li key={agentSlug} className="tool-row">
            <div className="profile-tool-heading">
              <MemberName slug={agentSlug} agentNames={agentNames} loading={loading} loadError={loadError} linked className="profile-text" />
              <span className="profile-text">{roleLabel}</span>
            </div>
          </li>)}
        </ul> : <Hint>{S.teams.detail.empty}</Hint>}
      </ProfileCard>
    </div>
  </div>;
}
