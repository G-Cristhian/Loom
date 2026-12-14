import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedTeam } from "../../src/teams/team.js";
import { Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { agentPath, teamPath } from "./lib/hash-router";

export function TeamDetail({ team, agents, loading, loadError, onDelete }: {
  team: SavedTeam; agents: SavedAgent[]; loading: boolean; loadError: boolean; onDelete: () => void;
}) {
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.identity.name]));
  return <div className="team-detail">
    <Breadcrumb name={team.name} />
    <ProfileHeader title={team.name} badge={S.types[team.type]} editHref={teamPath(team.id, true)} onDelete={onDelete}>
      <Hint>{S.teams.detail.created}{" "}<time dateTime={team.createdAt}>
        {new Date(team.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
      </time></Hint>
    </ProfileHeader>
    <div className="profile-grid">
      {team.description.trim() && <ProfileCard title={S.projects.fields.description}>
        <p className="profile-text">{team.description}</p>
      </ProfileCard>}
      <ProfileCard title={S.teams.members} wide>
        {team.members.length ? <ul>
          {team.members.map(({ agentSlug, roleLabel }) => <li key={agentSlug} className="tool-row profile-tool-heading">
            {agentNames.has(agentSlug)
              ? <a className="underline profile-text" href={agentPath(agentSlug)}>{agentNames.get(agentSlug)}</a>
              : <span className="hint profile-text">{loading || loadError ? agentSlug : S.teams.detail.deleted}</span>}
            <span className="profile-text">{roleLabel}</span>
          </li>)}
        </ul> : <Hint>{S.teams.detail.empty}</Hint>}
      </ProfileCard>
    </div>
  </div>;
}
