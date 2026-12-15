import { useState } from "react";
import { S } from "../../../src/strings";
import { isSessionBackend, type SessionInput } from "../../../src/sessions/session";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import { Card } from "../components/ui/card";
import { Field, Hint, NativeSelect } from "../shared";
import { NEW_AGENT_ROUTE } from "../lib/hash-router";
import { Composer } from "./session-chat";

export function SessionLauncher({ agents, projects, loading, resourcesError, sending, error, onSend }: {
  agents: SavedAgent[]; projects: SavedProject[]; loading: boolean; resourcesError: boolean;
  sending: boolean; error?: string; onSend: (input: SessionInput) => Promise<boolean>;
}) {
  const [agentId, setAgentId] = useState("");
  const [projectId, setProjectId] = useState("");
  let content;
  if (loading) content = <Hint>{S.sessions.resourcesLoading}</Hint>;
  else if (resourcesError) content = <Hint error>{S.sessions.resourcesError}</Hint>;
  else if (!agents.length) content = <><Hint>{S.sessions.noAgents}</Hint><a className="underline" href={NEW_AGENT_ROUTE}>{S.sessions.createAgent}</a></>;
  else content = <>
    <Field label={S.sessions.agent}><NativeSelect value={agentId} disabled={sending} onChange={(event) => setAgentId(event.target.value)}>
      <option value="">{S.sessions.chooseAgent}</option>
      {agents.map((agent) => <option key={agent.id} value={agent.id} disabled={!isSessionBackend(agent.backend.id)}>
        {agent.identity.name}{isSessionBackend(agent.backend.id) ? "" : ` (${S.sessions.unsupportedAgent})`}
      </option>)}
    </NativeSelect></Field>
    {!!projects.length && <Field label={S.sessions.project}><NativeSelect value={projectId} disabled={sending} onChange={(event) => setProjectId(event.target.value)}>
      <option value="">{S.sessions.noProject}</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
    </NativeSelect></Field>}
    <Composer disabled={sending} canSend={agents.some((agent) => agent.id === agentId && isSessionBackend(agent.backend.id))}
      onSend={(text) => onSend({ agentId, ...(projectId ? { projectId } : {}), text })} />
  </>;
  return <div className="session-center"><Card className="panel session-launcher"><h1>{S.sessions.launcher}</h1>
    {content}{error && <Hint error>{error}</Hint>}
  </Card></div>;
}
