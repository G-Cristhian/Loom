import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, File, Info, Pencil, Plus, SquarePlay, Trash2, Users } from "lucide-react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import {
  MAX_PROJECT_AGENTS,
  projectFields,
  type SavedProject,
} from "../../src/projects/project.js";
import { AgentIconTile } from "./agent-card";
import { AgentPickerDialog } from "./agent-picker";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Breadcrumb, Hint, ProfileCard, formatMediumDate } from "./shared";
import { agentPath, newSessionPath, projectPath } from "./lib/hash-router";
import { compareSessionSummaries, listSessions } from "./lib/session-store";
import { useFormSubmit } from "./lib/use-form-submit";
import { useSavedList } from "./lib/use-saved-list";
import { addContextFiles, removeContextFile } from "./lib/project-store";
import { ProjectCover } from "./projects/project-card";
import { RowMenu, RowMenuItem } from "./row-menu";
import { SessionRows } from "./sessions/session-rows";
import { ContextFileList } from "./context-file-list";

const RECENT_SESSIONS = 5;

function AssignedAgents({
  name,
  ids,
  agents,
  loading,
  loadError,
  saving,
  onChangeAgents,
}: {
  name: string;
  ids: string[];
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  saving: boolean;
  onChangeAgents: (change: (ids: string[]) => string[]) => Promise<void>;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const changed = useRef(false);
  useEffect(() => {
    if (saving || !changed.current) return;
    changed.current = false;
    if (document.activeElement === document.body) addButton.current?.focus();
  }, [saving]);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  if (loading) return <Hint>{S.library.loading}</Hint>;
  if (loadError) return <Hint error>{S.projects.assigned.loadError}</Hint>;

  const assigned = ids.flatMap((id) => agentsById.get(id) ?? []);
  const assignedIds = new Set(ids);
  const available = agents.filter((agent) => !assignedIds.has(agent.id));
  const unavailableHint =
    ids.length >= MAX_PROJECT_AGENTS
      ? S.projects.assigned.limit
      : !agents.length
        ? S.projects.assigned.libraryEmpty
        : !available.length
          ? S.projects.assigned.allAssigned
          : null;
  function change(update: (ids: string[]) => string[]) {
    changed.current = true;
    void onChangeAgents(update);
  }

  return (
    <>
      <Button
        ref={addButton}
        type="button"
        size="sm"
        className="card-action"
        disabled={saving || !!unavailableHint}
        onClick={() => setPickerOpen(true)}
      >
        <Plus aria-hidden="true" />
        {S.projects.assigned.add}
      </Button>
      {assigned.length ? (
        <ul className="assigned-agents">
          {assigned.map((agent) => (
            <li key={agent.id}>
              <AgentIconTile identity={agent.identity} />
              <div>
                <a href={agentPath(agent.id)}>{agent.identity.name}</a>
                <Hint>{agent.identity.role || S.library.noRole}</Hint>
              </div>
              <RowMenu name={agent.identity.name} disabled={saving}>
                <RowMenuItem href={agentPath(agent.id)}>
                  <Bot aria-hidden="true" />
                  {S.projects.assigned.view}
                </RowMenuItem>
                <RowMenuItem
                  danger
                  onSelect={() => change((ids) => ids.filter((id) => id !== agent.id))}
                >
                  <Trash2 aria-hidden="true" />
                  {S.projects.assigned.remove}
                </RowMenuItem>
              </RowMenu>
            </li>
          ))}
        </ul>
      ) : (
        <Hint>{S.projects.assigned.empty}</Hint>
      )}
      {unavailableHint && <Hint>{unavailableHint}</Hint>}
      <AgentPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title={S.projects.assigned.dialogTitle}
        description={S.projects.assigned.dialogHint(name)}
        agents={available}
        disabled={saving}
        onAdd={(agent) => {
          setPickerOpen(false);
          change((ids) => (ids.includes(agent.id) ? ids : [...ids, agent.id]));
        }}
      />
    </>
  );
}

export function ProjectDetail({
  project,
  agents,
  loading,
  loadError,
  onChangeAgents,
  onDelete,
  onSaved,
}: {
  project: SavedProject;
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  onChangeAgents: (change: (ids: string[]) => string[]) => Promise<void>;
  onDelete: () => void;
  onSaved: (saved: SavedProject) => void;
}) {
  const description = project.description?.trim();
  const fields = projectFields(project.type).filter(
    (field) => field.key !== "name" && field.key !== "description" && project[field.key]?.trim(),
  );
  const sessions = useSavedList(listSessions, compareSessionSummaries);
  const { submit, saving, error } = useFormSubmit(onChangeAgents, {
    invalid: S.projects.assigned.invalidError,
    storage: S.projects.assigned.saveError,
  });

  return (
    <div className="item-detail project-detail">
      <header className="project-banner">
        <ProjectCover type={project.type} />
        <div className="project-banner-text">
          <Breadcrumb name={project.name} href="#/projects" label={S.nav.projects} />
          <div className="profile-title">
            <h1>{project.name}</h1>
            <Badge>{S.types[project.type]}</Badge>
          </div>
          {description && <p className="profile-text project-description">{description}</p>}
          <Hint>
            {S.common.created}{" "}
            <time dateTime={project.createdAt}>{formatMediumDate(project.createdAt)}</time>
          </Hint>
        </div>
        <div className="button-row">
          <Button asChild>
            <a href={projectPath(project.id, true)}>
              <Pencil aria-hidden="true" />
              {S.projects.detail.editTitle}
            </a>
          </Button>
          <RowMenu name={project.name} variant="outline">
            <RowMenuItem danger onSelect={onDelete}>
              <Trash2 aria-hidden="true" />
              {S.projects.detail.delete}
            </RowMenuItem>
          </RowMenu>
        </div>
      </header>
      <div className="project-columns">
        <div>
          <ProfileCard title={S.library.recentSessions} icon={SquarePlay}>
            <Button asChild size="sm" className="card-action">
              <a href={newSessionPath("project", project.id)}>
                <Plus aria-hidden="true" />
                {S.sessions.newSession}
              </a>
            </Button>
            <SessionRows
              sessions={sessions.items.filter((session) => session.projectId === project.id)}
              limit={RECENT_SESSIONS}
              empty={S.sessions.noneInProject}
              loading={sessions.loading}
              loadError={sessions.loadError}
              onRetry={sessions.reload}
            />
          </ProfileCard>
          <ProfileCard title={S.projects.detail.details} icon={Info}>
            {fields.length ? (
              <dl className="project-fields">
                {fields.map((field) => (
                  <div key={field.key}>
                    <dt>{field.label}</dt>
                    <dd className="profile-text">
                      {field.options?.[project[field.key]!] ?? project[field.key]}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <Hint>{S.projects.detail.empty}</Hint>
            )}
          </ProfileCard>
        </div>
        <div>
          <ProfileCard title={S.projects.assigned.title} icon={Users}>
            <AssignedAgents
              name={project.name}
              ids={project.agents}
              agents={agents}
              loading={loading}
              loadError={loadError}
              saving={saving}
              onChangeAgents={submit}
            />
            {error && <Hint error>{error}</Hint>}
          </ProfileCard>
          <ProfileCard title={S.contextFiles.title} icon={File}>
            <ContextFileList
              scope="project"
              id={project.id}
              paths={project.contextFiles}
              onAdd={async () => onSaved(await addContextFiles(project.id))}
              onRemove={async (path) => onSaved(await removeContextFile(project.id, path))}
            />
          </ProfileCard>
        </div>
      </div>
    </div>
  );
}
