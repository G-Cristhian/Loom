import { useEffect, useRef, useState } from "react";
import type { Profile } from "../../../src/profile/profile";
import { S } from "../../../src/strings";
import { isSessionBackend, type Session, type SessionInput } from "../../../src/sessions/session";
import type { SavedAgent } from "../../../src/agents/agent";
import type { SavedProject } from "../../../src/projects/project";
import type { SavedTemplate } from "../../../src/templates/template";
import { ConfirmDialog } from "../delete-confirmation";
import { Card } from "../components/ui/card";
import { Field, Hint, NativeSelect, RetryHint } from "../shared";
import {
  NEW_AGENT_ROUTE,
  NEW_SESSION_ROUTE,
  sessionPath,
  type SessionPreset,
} from "../lib/hash-router";
import { sessionAgent } from "../lib/session-agent";
import { Composer, SessionError } from "./session-chat";
import { useGeminiConnection } from "./use-gemini-connection";
import { supportsImages } from "../../../src/agents/agent-data";

export function SessionLauncher({
  profile,
  agents,
  projects,
  templates,
  loading,
  resourcesError,
  sending,
  error,
  onSend,
  continuation,
  preset,
}: {
  profile?: Profile;
  agents: SavedAgent[];
  projects: SavedProject[];
  templates: SavedTemplate[];
  loading: boolean;
  resourcesError: boolean;
  sending: boolean;
  error?: string;
  onSend: (input: SessionInput) => Promise<boolean>;
  continuation?: Session;
  preset?: SessionPreset;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const continuationId = continuation?.id;
  useEffect(() => {
    if (continuationId) heading.current?.focus();
  }, [continuationId]);
  const [agentId, setAgentId] = useState("");
  const [projectId, setProjectId] = useState("");
  const agent = sessionAgent(agents, agentId);
  const gemini = useGeminiConnection(agent?.backend.id === "gemini");
  const picked = useRef({ agent: false, project: false });
  useEffect(() => {
    if ((!profile && !continuation) || loading || resourcesError) return;
    if (!picked.current.agent) {
      picked.current.agent = true;
      const agent = sessionAgent(
        agents,
        continuation ? continuation.agentId : (preset?.agentId ?? profile?.defaultAgentId),
      );
      if (agent) setAgentId(agent.id);
    }
    if (!picked.current.project) {
      picked.current.project = true;
      const project = projects.find(
        (project) =>
          project.id ===
          (continuation
            ? continuation.projectId
            : (preset?.projectId ?? profile?.defaultProjectId)),
      );
      if (project) setProjectId(project.id);
    }
  }, [
    profile,
    continuation,
    preset?.agentId,
    preset?.projectId,
    agents,
    projects,
    loading,
    resourcesError,
  ]);
  const [text, setText] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [lastFill, setLastFill] = useState<string>();
  const [pendingTemplate, setPendingTemplate] = useState<SavedTemplate | null>(null);
  function fill(template: SavedTemplate) {
    setText(template.text);
    setLastFill(template.text);
    setTemplateId(template.id);
    setPendingTemplate(null);
  }
  function pick(id: string) {
    if (!id) {
      setTemplateId("");
      return;
    }
    const template = templates.find((item) => item.id === id);
    if (!template) return;
    if (!text.trim() || text === lastFill) fill(template);
    else setPendingTemplate(template);
  }
  function changeText(value: string) {
    setText(value);
    if (!value.trim()) setTemplateId("");
  }
  let content;
  if (loading) content = <Hint>{S.sessions.resourcesLoading}</Hint>;
  else if (resourcesError) content = <Hint error>{S.sessions.resourcesError}</Hint>;
  else if (!agents.length)
    content = (
      <>
        <Hint>{S.sessions.noAgents}</Hint>
        <a className="underline" href={NEW_AGENT_ROUTE}>
          {S.sessions.createAgent}
        </a>
      </>
    );
  else
    content = (
      <>
        <Field label={S.sessions.agent}>
          <NativeSelect
            value={agentId}
            disabled={sending}
            onChange={(event) => {
              picked.current.agent = true;
              setAgentId(event.target.value);
            }}
          >
            <option value="">{S.sessions.chooseAgent}</option>
            {agents.map((agent) => (
              <option
                key={agent.id}
                value={agent.id}
                disabled={!isSessionBackend(agent.backend.id)}
              >
                {agent.identity.name}
                {isSessionBackend(agent.backend.id) ? "" : ` (${S.sessions.unsupportedAgent})`}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {!!templates.length && (
          <Field label={S.templates.pick}>
            <NativeSelect
              value={templateId}
              disabled={sending}
              onChange={(event) => pick(event.target.value)}
            >
              <option value="">{S.templates.none}</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )}
        {!!projects.length && (
          <Field label={S.sessions.project}>
            <NativeSelect
              value={projectId}
              disabled={sending}
              onChange={(event) => {
                picked.current.project = true;
                setProjectId(event.target.value);
              }}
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
        {gemini.error === "failed" ? (
          <RetryHint onRetry={gemini.retry}>{S.settings.geminiKey.loadError}</RetryHint>
        ) : (
          gemini.error && <SessionError code={gemini.error} agentId={agentId} backend="gemini" />
        )}
        <Composer
          value={text}
          onChange={changeText}
          disabled={sending || gemini.checking || !!gemini.error}
          canSend={!!agent}
          imagesSupported={!!agent && supportsImages(agent.backend.id, agent.backend.model)}
          onSend={(text, images) =>
            onSend({
              agentId,
              ...(projectId && projects.some((project) => project.id === projectId)
                ? { projectId }
                : {}),
              text,
              ...(images?.length ? { images } : {}),
              ...(continuation ? { continueFrom: continuation.id } : {}),
            })
          }
        />
      </>
    );
  return (
    <div className="session-center">
      <Card className="panel session-launcher">
        <h1 ref={heading} tabIndex={-1}>
          {S.sessions.launcher}
        </h1>
        {continuation && (
          <div className="text-sm text-muted-foreground">
            <p>
              {S.sessions.continue.continuing}{" "}
              <a className="underline" href={sessionPath(continuation.id)}>
                {continuation.title}
              </a>
            </p>
            <a className="underline" href={NEW_SESSION_ROUTE}>
              {S.sessions.continue.startFresh}
            </a>
            {!loading &&
              !resourcesError &&
              !agentId &&
              !agents.some((agent) => agent.id === continuation.agentId) && (
                <Hint>{S.sessions.continue.deletedAgent}</Hint>
              )}
          </div>
        )}
        {content}
        {error && <Hint error>{error}</Hint>}
        <ConfirmDialog
          open={pendingTemplate !== null}
          title={S.templates.replaceTitle}
          description={S.templates.replaceDescription}
          confirmLabel={S.templates.replace}
          cancelLabel={S.templates.keep}
          onClose={() => setPendingTemplate(null)}
          onConfirm={() => {
            if (pendingTemplate) fill(pendingTemplate);
          }}
        />
      </Card>
    </div>
  );
}
