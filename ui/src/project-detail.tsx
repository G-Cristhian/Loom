import { useState } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { projectFields, type SavedProject } from "../../src/projects/project.js";
import { Card } from "./components/ui/card";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { MemberName, useAgentNames } from "./member-name";
import { projectPath } from "./lib/hash-router";
import { setProjectAgents } from "./lib/project-store";
import { useFormSubmit } from "./lib/use-form-submit";

export function ProjectDetail({ project, agents, loading, loadError, onSaved, onDelete }: {
  project: SavedProject; agents: SavedAgent[]; loading: boolean; loadError: boolean;
  onSaved: (project: SavedProject) => void; onDelete: () => void;
}) {
  const fields = projectFields(project.type).filter((field) => field.key !== "name" && project[field.key]?.trim());
  const [pickerOpen, setPickerOpen] = useState(false);
  const agentNames = useAgentNames(agents);
  const assigned = project.agents.flatMap((id) => agents.find((agent) => agent.id === id) ?? []);
  const available = agents.filter((agent) => !project.agents.includes(agent.id));
  const unavailableHint = !agents.length ? S.projects.assigned.libraryEmpty : !available.length ? S.projects.assigned.allAssigned : null;
  const { submit, saving, error } = useFormSubmit(async (ids: string[]) => {
    onSaved(await setProjectAgents(project.id, ids));
  }, { invalid: S.projects.assigned.invalidError, storage: S.projects.assigned.saveError });

  return <div className="item-detail">
    <Breadcrumb name={project.name} />
    <ProfileHeader title={project.name} badge={S.types[project.type]} createdAt={project.createdAt}
      editHref={projectPath(project.id, true)} onDelete={onDelete} />
    <div className="profile-grid">
      {fields.length ? fields.map((field) => <ProfileCard key={field.key} title={field.label}>
        <p className="profile-text">{field.options?.[project[field.key]!] ?? project[field.key]}</p>
      </ProfileCard>) : <Card className="panel profile-wide"><Hint>{S.projects.detail.empty}</Hint></Card>}
      <ProfileCard title={S.projects.assigned.title} wide>
        {loading ? <Hint>{S.projects.assigned.loading}</Hint> : loadError ? <Hint error>{S.projects.assigned.loadError}</Hint> : <>
          {assigned.length ? <ul>
            {assigned.map((agent) => <li key={agent.id} className="tool-row">
              <div className="profile-tool-heading">
                <div className="library-name min-w-0">
                  <span className="agent-dot" data-color={agent.identity.color} aria-hidden="true" />
                  <MemberName slug={agent.id} agentNames={agentNames} loading={false} loadError={false} linked className="profile-text" />
                </div>
                <Button type="button" variant="outline" size="sm" disabled={saving}
                  aria-label={`${S.common.remove} ${agent.identity.name}`}
                  onClick={() => void submit(project.agents.filter((id) => id !== agent.id))}>{S.common.remove}</Button>
              </div>
            </li>)}
          </ul> : <Hint>{S.projects.assigned.empty}</Hint>}
          <Button type="button" variant="outline" className="self-start" disabled={saving || !available.length}
            onClick={() => setPickerOpen(true)}>{S.projects.assigned.add}</Button>
          {unavailableHint && <Hint>{unavailableHint}</Hint>}
          <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
            <DialogContent aria-describedby={undefined}>
              <DialogHeader><DialogTitle>{S.projects.assigned.dialogTitle}</DialogTitle></DialogHeader>
              <ul className="max-h-80 overflow-y-auto">
                {available.map((agent) => <li key={agent.id}>
                  <Button type="button" variant="ghost" className="w-full justify-start whitespace-normal text-left h-auto" disabled={saving}
                    onClick={() => { setPickerOpen(false); void submit([...project.agents, agent.id]); }}>
                    <span className="agent-dot" data-color={agent.identity.color} aria-hidden="true" />
                    <span className="profile-text">{agent.identity.name}</span>
                  </Button>
                </li>)}
              </ul>
            </DialogContent>
          </Dialog>
        </>}
        {error && <Hint error>{error}</Hint>}
      </ProfileCard>
    </div>
  </div>;
}
