import { useEffect, useMemo, useRef, useState } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { ITEM_TYPE_IDS, isItemType, type ItemType } from "../../src/item-types.js";
import { PROJECT_FIELDS } from "../../src/projects/project.js";
import { MAX_TEAM_MEMBERS, type TeamInput, type TeamMember } from "../../src/teams/team.js";
import { normalizeTeam } from "../../src/teams/team-validation.js";
import { FormHeader } from "./builder/form-header";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { ProjectFieldInput } from "./project-field-input";
import { NEW_AGENT_ROUTE } from "./lib/hash-router";
import { useFormSubmit } from "./lib/use-form-submit";
import { Field, Hint, NativeSelect } from "./shared";

const createCopy = { title: S.home.newTeam, description: S.teams.description, saveLabel: S.teams.save };
const editCopy = { title: S.teams.detail.editTitle, description: S.teams.detail.editDescription, saveLabel: S.edit.save };

export function TeamCreator({ initial, agents, loading, loadError, onSave, onExit, onDirtyChange }: {
  initial?: TeamInput;
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  onSave: (input: TeamInput) => Promise<void>;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const copy = initial ? editCopy : createCopy;
  const [baseline] = useState(() => ({
    name: initial?.name ?? "", type: initial?.type ?? ("" as const), description: initial?.description ?? "", members: initial?.members ?? [],
  }));
  const [name, setName] = useState(baseline.name);
  const [type, setType] = useState<ItemType | "">(baseline.type);
  const [description, setDescription] = useState(baseline.description);
  const [members, setMembers] = useState<TeamMember[]>(baseline.members);
  const [selectedAgent, setSelectedAgent] = useState("");
  const [attempted, setAttempted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const typeInput = useRef<HTMLSelectElement>(null);
  const roleInputs = useRef(new Map<string, HTMLInputElement>());
  const agentNames = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.identity.name])), [agents]);
  const memberSlugs = new Set(members.map((member) => member.agentSlug));
  const available = agents.filter((agent) => !memberSlugs.has(agent.id));
  const full = members.length >= MAX_TEAM_MEMBERS;
  const { submit, saving, error, setError } = useFormSubmit(async () => {
    await onSave(normalizeTeam({ name, type, description, members }));
    onExit();
  }, { invalid: S.teams.invalidError, storage: S.teams.saveError });

  useEffect(() => {
    onDirtyChange(name.trim() !== baseline.name.trim() || type !== baseline.type || description.trim() !== baseline.description.trim()
      || members.length !== baseline.members.length || members.some((member, index) =>
        member.agentSlug !== baseline.members[index]?.agentSlug || member.roleLabel.trim() !== baseline.members[index]?.roleLabel.trim()));
  }, [name, type, description, members, baseline, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  function addMember() {
    if (full || !selectedAgent) return;
    setMembers((current) => [...current, { agentSlug: selectedAgent, roleLabel: "" }]);
    setSelectedAgent("");
  }

  function updateRole(slug: string, value: string) {
    setMembers((current) => current.map((member) => member.agentSlug === slug ? { ...member, roleLabel: value } : member));
  }

  function removeMember(slug: string) {
    setMembers((current) => current.filter((member) => member.agentSlug !== slug));
  }

  async function save() {
    if (saving) return;
    setAttempted(true);
    setError(null);
    if (!name.trim()) { nameInput.current?.focus(); return; }
    if (!type) { typeInput.current?.focus(); return; }
    const emptyRole = members.find((member) => !member.roleLabel.trim());
    if (emptyRole) {
      roleInputs.current.get(emptyRole.agentSlug)?.focus();
      return;
    }
    await submit();
  }

  return <form className="builder" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <FormHeader {...copy}
      saving={saving} error={error} onCancel={onExit} />
    <Card className="panel">
      <fieldset className="form" disabled={saving}>
        <ProjectFieldInput field={PROJECT_FIELDS.name} value={name} onChange={setName} inputRef={nameInput}
          error={attempted && !name.trim() ? S.teams.nameError : null} />
        <Field label={S.teams.type} error={attempted && !type ? S.teams.typeError : null}>
          <NativeSelect ref={typeInput} value={type} required aria-required
            onChange={(event) => { setType(isItemType(event.target.value) ? event.target.value : ""); setError(null); }}>
            <option value="">{S.teams.typePlaceholder}</option>
            {ITEM_TYPE_IDS.map((id) => <option key={id} value={id}>{S.types[id]}</option>)}
          </NativeSelect>
        </Field>
        <ProjectFieldInput field={PROJECT_FIELDS.description} value={description} onChange={setDescription} />
      </fieldset>
    </Card>
    <Card className="panel">
      <fieldset className="form" disabled={saving}>
        <legend className="mb-3 text-lg font-semibold">{S.teams.members}</legend>
        {loading ? <Hint>{S.library.loading}</Hint> : loadError ? <Hint error>{S.library.loadError}</Hint>
          : agents.length === 0 ? <Hint>{S.teams.noAgents} <a className="underline" href={NEW_AGENT_ROUTE}>{S.home.newAgent}</a></Hint> : <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label={S.teams.agent}>
                <NativeSelect value={selectedAgent} onChange={(event) => setSelectedAgent(event.target.value)}
                  disabled={!available.length || full}>
                  <option value="">{S.teams.agentPlaceholder}</option>
                  {available.map((agent) => <option key={agent.id} value={agent.id}>{agent.identity.name}</option>)}
                </NativeSelect>
              </Field>
            </div>
            <Button type="button" variant="outline" onClick={addMember} disabled={!selectedAgent || full}>{S.teams.add}</Button>
          </div>
          {full ? <Hint>{S.teams.memberLimit}</Hint> : !available.length && <Hint>{S.teams.allAdded}</Hint>}
        </>}
        {members.length > 0 && <ul className="library-list">
          {members.map((member) => <li key={member.agentSlug}>
            <Card className="library-card">
              <h3 className={agentNames.has(member.agentSlug) ? undefined : "hint"}>
                {agentNames.get(member.agentSlug) ?? (loading || loadError ? member.agentSlug : S.teams.detail.deleted)}
              </h3>
              <Field label={S.teams.roleLabel} error={attempted && !member.roleLabel.trim() ? S.teams.roleError : null}>
                <Input value={member.roleLabel} placeholder={S.teams.rolePlaceholder} required aria-required maxLength={100}
                  ref={(input) => { if (input) roleInputs.current.set(member.agentSlug, input); else roleInputs.current.delete(member.agentSlug); }}
                  onChange={(event) => updateRole(member.agentSlug, event.target.value)} />
              </Field>
              <Button type="button" variant="outline" className="self-start"
                onClick={() => removeMember(member.agentSlug)}>{S.teams.remove}</Button>
            </Card>
          </li>)}
        </ul>}
      </fieldset>
    </Card>
  </form>;
}
