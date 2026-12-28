import { useMemo, useState } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { MAX_PROJECT_AGENTS, projectFields, type SavedProject } from "../../src/projects/project.js";
import { Card } from "./components/ui/card";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { AgentLabel, Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { newSessionPath, projectPath } from "./lib/hash-router";
import { RecentSessions } from "./sessions/recent-sessions";
import { useFormSubmit } from "./lib/use-form-submit";
import { addContextFiles, removeContextFile } from "./lib/project-store";
import { ContextFileList } from "./context-file-list";

function AssignedAgents({ ids, agents, loading, loadError, saving, onChangeAgents }: {
  ids: string[]; agents: SavedAgent[]; loading: boolean; loadError: boolean; saving: boolean;
  onChangeAgents: (change: (ids: string[]) => string[]) => Promise<void>;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  if (loading) return <Hint>{S.library.loading}</Hint>;
  if (loadError) return <Hint error>{S.projects.assigned.loadError}</Hint>;

  const assigned = ids.flatMap((id) => agentsById.get(id) ?? []);
  const assignedIds = new Set(ids);
  const available = agents.filter((agent) => !assignedIds.has(agent.id));
  const unavailableHint = ids.length >= MAX_PROJECT_AGENTS ? S.projects.assigned.limit
    : !agents.length ? S.projects.assigned.libraryEmpty
    : !available.length ? S.projects.assigned.allAssigned : null;

  return <>
    {assigned.length ? <ul>
      {assigned.map((agent) => <li key={agent.id} className="tool-row">
        <div className="profile-tool-heading">
          <div className="library-name min-w-0"><AgentLabel agent={agent} linked /></div>
          <Button type="button" variant="outline" size="sm" disabled={saving}
            aria-label={`${S.common.remove} ${agent.identity.name}`}
            onClick={() => void onChangeAgents((ids) => ids.filter((id) => id !== agent.id))}>{S.common.remove}</Button>
        </div>
      </li>)}
    </ul> : <Hint>{S.projects.assigned.empty}</Hint>}
    <Button type="button" variant="outline" className="self-start" disabled={saving || !!unavailableHint}
      onClick={() => setPickerOpen(true)}>{S.projects.assigned.add}</Button>
    {unavailableHint && <Hint>{unavailableHint}</Hint>}
    <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{S.projects.assigned.dialogTitle}</DialogTitle></DialogHeader>
        <ul className="max-h-80 overflow-y-auto">
          {available.map((agent) => <li key={agent.id}>
            <Button type="button" variant="ghost" className="w-full justify-start whitespace-normal text-left h-auto" disabled={saving}
              onClick={() => {
                setPickerOpen(false);
                void onChangeAgents((ids) => ids.includes(agent.id) ? ids : [...ids, agent.id]);
              }}>
              <AgentLabel agent={agent} />
            </Button>
          </li>)}
        </ul>
      </DialogContent>
    </Dialog>
  </>;
}

export function ProjectDetail({ project, agents, loading, loadError, onChangeAgents, onDelete, onSaved }: {
  project: SavedProject; agents: SavedAgent[]; loading: boolean; loadError: boolean;
  onChangeAgents: (change: (ids: string[]) => string[]) => Promise<void>; onDelete: () => void; onSaved: (saved: SavedProject) => void;
}) {
  const fields = projectFields(project.type).filter((field) => field.key !== "name" && project[field.key]?.trim());
  const { submit, saving, error } = useFormSubmit(onChangeAgents,
    { invalid: S.projects.assigned.invalidError, storage: S.projects.assigned.saveError });

  return <div className="item-detail">
    <Breadcrumb name={project.name} href="#/projects" label={S.nav.projects} />
    <ProfileHeader title={project.name} badge={S.types[project.type]} createdAt={project.createdAt}
      startHref={newSessionPath("project", project.id)} editHref={projectPath(project.id, true)} onDelete={onDelete} />
    <div className="profile-grid">
      {fields.length ? fields.map((field) => <ProfileCard key={field.key} title={field.label}>
        <p className="profile-text">{field.options?.[project[field.key]!] ?? project[field.key]}</p>
      </ProfileCard>) : <Card className="panel profile-wide"><Hint>{S.projects.detail.empty}</Hint></Card>}
      <ProfileCard title={S.contextFiles.title}><ContextFileList scope="project" id={project.id} paths={project.contextFiles}
        onAdd={async () => onSaved(await addContextFiles(project.id))}
        onRemove={async (path) => onSaved(await removeContextFile(project.id, path))} /></ProfileCard>
      <ProfileCard title={S.projects.assigned.title} wide>
        <AssignedAgents ids={project.agents} agents={agents} loading={loading} loadError={loadError}
          saving={saving} onChangeAgents={submit} />
        {error && <Hint error>{error}</Hint>}
      </ProfileCard>
      <RecentSessions matches={(session) => session.projectId === project.id} empty={S.sessions.noneInProject} />
    </div>
  </div>;
}
