import { useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import { type Session, type SessionSummary } from "../../../src/sessions/session";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EmptyState, Field, Hint, NativeSelect } from "../shared";
import { NEW_AGENT_ROUTE, NEW_SESSION_ROUTE, sessionPath } from "../lib/hash-router";
import { request } from "../lib/bridge-request";
import { Composer, SessionChat } from "./session-chat";
import type { SessionTurn } from "./use-session-events";

export function SessionsScreen({ id, agents, projects, loadingResources, resourcesError, turns, navigate }: {
  id: string; agents: SavedAgent[]; projects: SavedProject[]; loadingResources: boolean; resourcesError: boolean;
  turns: Record<string, SessionTurn>; navigate: (path: string) => void;
}) {
  const [items, setItems] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [retryList, setRetryList] = useState(0);
  const [session, setSession] = useState<Session>();
  const [loadingSession, setLoadingSession] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retrySession, setRetrySession] = useState(0);
  const [agentId, setAgentId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const sendLock = useRef(false);
  const route = useRef(id);
  route.current = id;
  const isNew = id === "new";
  useEffect(() => { if (isNew) { setAgentId(""); setProjectId(""); } }, [isNew]);
  const revision = Object.values(turns).reduce((total, turn) => total + turn.revision, 0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setListError(false);
    void request(() => window.loom.sessions.list()).then((saved) => { if (!cancelled) setItems(saved); })
      .catch(() => { if (!cancelled) setListError(true); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [retryList, revision]);
  const turn = turns[id];
  useEffect(() => {
    let cancelled = false;
    setSendError(false); setLoadError(false);
    if (!id || isNew) { setSession(undefined); setLoadingSession(false); return; }
    setLoadingSession(true);
    void request(() => window.loom.sessions.get(id)).then((saved) => { if (!cancelled) setSession(saved); })
      .catch(() => { if (!cancelled) setLoadError(true); }).finally(() => { if (!cancelled) setLoadingSession(false); });
    return () => { cancelled = true; };
  }, [id, isNew, retrySession, turn?.revision]);

  async function send(text: string): Promise<boolean> {
    if (sendLock.current) return false;
    const selectedAgent = isNew ? agentId : session?.agentId;
    if (!selectedAgent) return false;
    sendLock.current = true; setSending(true); setSendError(false);
    const previousRoute = id;
    try {
      const selectedProject = isNew ? projectId : session?.projectId;
      const result = await request(() => window.loom.sessions.send(isNew ? null : id,
        { agentId: selectedAgent, ...(selectedProject ? { projectId: selectedProject } : {}), text }));
      if (route.current === previousRoute) {
        if (isNew) navigate(sessionPath(result.sessionId));
        else setRetrySession((value) => value + 1);
      }
      return true;
    } catch { if (route.current === previousRoute) setSendError(true); return false; }
    finally { sendLock.current = false; setSending(false); }
  }
  const newButton = <Button asChild><a href={NEW_SESSION_ROUTE}>{S.sessions.newSession}</a></Button>;
  return <div className="sessions-layout">
    <aside className="sessions-list" aria-label={S.sessions.list}>
      <div className="sessions-list-header"><h2>{S.sessions.title}</h2>{newButton}</div>
      {loading && <Hint>{S.sessions.loading}</Hint>}
      {listError && <div><Hint error>{S.sessions.listError}</Hint><Button variant="outline" onClick={() => setRetryList((value) => value + 1)}>{S.sessions.retry}</Button></div>}
      <ul>{items.map((item) => <li key={item.id}><a href={sessionPath(item.id)} aria-current={item.id === id ? "page" : undefined}>
        <strong>{item.agentName}</strong><span>{item.preview}</span>
      </a></li>)}</ul>
    </aside>
    <section className="sessions-pane">
      {!isNew && resourcesError && <Hint error>{S.sessions.resourcesError}</Hint>}
      {isNew ? <div className="session-center"><Card className="panel session-launcher"><h1>{S.sessions.launcher}</h1>
        {loadingResources ? <Hint>{S.sessions.resourcesLoading}</Hint> : resourcesError ? <Hint error>{S.sessions.resourcesError}</Hint>
          : !agents.length ? <><Hint>{S.sessions.noAgents}</Hint><a className="underline" href={NEW_AGENT_ROUTE}>{S.sessions.createAgent}</a></>
          : <>
            <Field label={S.sessions.agent}><NativeSelect value={agentId} disabled={sending} onChange={(event) => setAgentId(event.target.value)}>
              <option value="">{S.sessions.chooseAgent}</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id} disabled={agent.backend.id === "gpt"}>
                {agent.identity.name}{agent.backend.id === "gpt" ? ` (${S.sessions.unsupportedAgent})` : ""}
              </option>)}
            </NativeSelect></Field>
            {!!projects.length && <Field label={S.sessions.project}><NativeSelect value={projectId} disabled={sending} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">{S.sessions.noProject}</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </NativeSelect></Field>}
            <Composer key={isNew ? "launcher" : id} disabled={sending} canSend={agents.some((agent) => agent.id === agentId && agent.backend.id !== "gpt")} onSend={send} />
          </>}
        {sendError && <Hint error>{S.sessions.errors.failed}</Hint>}
      </Card></div> : id ? loadError ? <EmptyState><Hint error>{S.sessions.loadError}</Hint>
        <Button variant="outline" onClick={() => setRetrySession((value) => value + 1)}>{S.sessions.retry}</Button></EmptyState>
        : session?.id === id ? <SessionChat key={id} session={session} agent={agents.find((agent) => agent.id === session.agentId)}
          agentsReady={!loadingResources && !resourcesError} turn={turn} sending={sending} onSend={send} error={sendError} />
        : loadingSession && <EmptyState><Hint>{S.sessions.loading}</Hint></EmptyState>
        : <div className="session-center"><EmptyState>{!loading && !listError && !items.length
          ? <><h1>{S.sessions.empty}</h1><p>{S.sessions.emptyHint}</p>{newButton}</>
          : !!items.length && <p>{S.sessions.pickSession}</p>}</EmptyState></div>}
    </section>
  </div>;
}
