import { isSessionBackend } from "../../src/sessions/session";
import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import { Textarea } from "./components/ui/textarea";
import { Field, NativeSelect } from "./shared";
import { request } from "./lib/bridge-request";
import { sessionPath } from "./lib/hash-router";
import type { SavedProject } from "../../src/projects/project";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { SavedTeam } from "../../src/teams/team.js";
import { Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { MemberName, useAgentNames } from "./member-name";
import { teamPath } from "./lib/hash-router";

export function TeamDetail({ team, agents, loading, loadError, onDelete, projects = [], defaultProjectId, onOpen }: {
  team: SavedTeam; agents: SavedAgent[]; loading: boolean; loadError: boolean; onDelete: () => void; projects?: SavedProject[]; defaultProjectId?: string; onOpen?: (path: string) => void;
}) {
  const agentNames = useAgentNames(agents);
  const [task, setTask] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => { if (defaultProjectId) setProjectId(defaultProjectId); }, [defaultProjectId]);
  const available = team.members.filter((member) => agents.some((agent) => agent.id === member.agentSlug && !agent.imported && isSessionBackend(agent.backend.id)));
  const lead = available.find((member) => member.agentSlug === team.leadAgentId) ?? available[0];
  async function start() {
    if (!task.trim() || !lead || busy) return;
    setBusy(true); setError(false);
    try {
      const result = await request(() => window.loom.teams.start(team.id, task, projectId || undefined));
      if ("error" in result) { setError(true); return; }
      if (onOpen) onOpen(sessionPath(result.sessionId)); else location.hash = sessionPath(result.sessionId);
    } catch { setError(true); } finally { setBusy(false); }
  }
  return <div className="item-detail">
    <Breadcrumb name={team.name} href="#/teams" label={S.nav.teams} />
    <ProfileHeader title={team.name} badge={S.types[team.type]} createdAt={team.createdAt}
      editHref={teamPath(team.id, true)} onDelete={onDelete} />
    <div className="profile-grid">
      <ProfileCard title={S.teams.taskTitle} wide>
        <form className="form" onSubmit={(event) => { event.preventDefault(); void start(); }}>
          <Textarea aria-label={S.teams.taskTitle} placeholder={S.teams.taskPlaceholder} value={task} maxLength={20000} onChange={(event) => setTask(event.target.value)} />
          {lead && <p>{S.teams.lead}: {agentNames.get(lead.agentSlug)}</p>}
          {!loading && !loadError && team.members.filter((member) => !available.includes(member)).map((member) => <Hint key={member.agentSlug}>{S.teams.missing(agentNames.get(member.agentSlug) ?? member.agentSlug)}</Hint>)}
          {!loading && !loadError && lead && available.length === 1 && <Hint>{S.teams.alone}</Hint>}
          {!loading && !loadError && !lead && <Hint>{S.teams.noLead}</Hint>}
          {!!projects.length && <Field label={S.sessions.project}><NativeSelect value={projectId} onChange={(event) => setProjectId(event.target.value)}><option value="">{S.sessions.noProject}</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</NativeSelect></Field>}
          {error && <Hint error>{S.teams.runError}</Hint>}
          <Button type="submit" disabled={busy || loading || loadError || !lead || !task.trim()}>{S.teams.start}</Button>
        </form>
      </ProfileCard>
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
