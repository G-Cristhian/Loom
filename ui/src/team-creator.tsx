import { useEffect, useMemo, useRef, useState } from "react";
import { S } from "../../src/strings";
import type { AgentCover } from "../../src/agents/agent-covers.js";
import type { SavedAgent } from "../../src/agents/agent.js";
import { ITEM_TYPE_IDS, isItemType, type ItemType } from "../../src/item-types.js";
import { PROJECT_FIELDS } from "../../src/projects/project.js";
import type { TeamInput, TeamMember } from "../../src/teams/team.js";
import { normalizeTeam } from "../../src/teams/team-validation.js";
import { CoverPicker } from "./builder/cover-picker";
import { FormHeader } from "./builder/form-header";
import { Card } from "./components/ui/card";
import { ProjectFieldInput } from "./project-field-input";
import { teamPath } from "./lib/hash-router";
import { useFormSubmit } from "./lib/use-form-submit";
import { Breadcrumb, Field, NativeSelect } from "./shared";
import { TeamMembersEditor } from "./team-members-editor";
import { TeamCover, teamCover } from "./teams/team-card";

type TeamForm = {
  name: string;
  type: ItemType | "";
  description: string;
  members: TeamMember[];
  leadAgentId?: string;
  cover: AgentCover;
};

function snapshot({ name, type, description, members, leadAgentId, cover }: TeamForm) {
  return JSON.stringify({
    name: name.trim(),
    type,
    description: description.trim(),
    leadAgentId: leadAgentId || members[0]?.agentSlug,
    cover,
    members: members.map(({ agentSlug, roleLabel }) => ({
      agentSlug,
      roleLabel: roleLabel.trim(),
    })),
  });
}

export function TeamCreator({
  initial,
  agents,
  loading,
  loadError,
  onSave,
  onExit,
  onDirtyChange,
}: {
  initial?: TeamInput & { id: string };
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  onSave: (input: TeamInput) => Promise<void>;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [baseline] = useState<TeamForm>(() => ({
    name: initial?.name ?? "",
    type: initial?.type ?? "",
    description: initial?.description ?? "",
    members: initial?.members ?? [],
    leadAgentId: initial?.leadAgentId,
    cover: initial?.cover ?? "",
  }));
  const baselineSnapshot = useMemo(() => snapshot(baseline), [baseline]);
  const [name, setName] = useState(baseline.name);
  const [type, setType] = useState(baseline.type);
  const [description, setDescription] = useState(baseline.description);
  const [members, setMembers] = useState(baseline.members);
  const [cover, setCover] = useState(baseline.cover);
  const [leadAgentId, setLeadAgentId] = useState(baseline.leadAgentId ?? "");
  const lead = members.some((member) => member.agentSlug === leadAgentId)
    ? leadAgentId
    : members[0]?.agentSlug;
  const [attempted, setAttempted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const typeInput = useRef<HTMLSelectElement>(null);
  const [roleInputs] = useState(() => new Map<string, HTMLInputElement>());
  const { submit, saving, error, setError } = useFormSubmit(
    async () => {
      await onSave(
        normalizeTeam({
          name,
          type,
          description,
          members,
          ...(lead ? { leadAgentId: lead } : {}),
          ...(cover ? { cover } : {}),
        }),
      );
      onExit();
    },
    { invalid: S.teams.invalidError, storage: S.teams.saveError },
  );

  useEffect(() => {
    onDirtyChange(
      snapshot({ name, type, description, members, leadAgentId: lead, cover }) !== baselineSnapshot,
    );
  }, [name, type, description, members, lead, cover, baselineSnapshot, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function save() {
    if (saving) return;
    setAttempted(true);
    setError(null);
    if (!name.trim()) {
      nameInput.current?.focus();
      return;
    }
    if (!type) {
      typeInput.current?.focus();
      return;
    }
    const emptyRole = members.find((member) => !member.roleLabel.trim());
    if (emptyRole) {
      roleInputs.get(emptyRole.agentSlug)?.focus();
      return;
    }
    await submit();
  }

  return (
    <form
      className="builder project-form team-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Breadcrumb
        href="#/teams"
        label={S.nav.teams}
        name={initial ? S.common.edit : S.home.newTeam}
        parent={initial && { name: initial.name, href: teamPath(initial.id) }}
      />
      <FormHeader
        title={initial ? S.teams.detail.editTitle : S.home.newTeam}
        saveLabel={initial ? S.edit.save : S.teams.save}
        saving={saving}
        error={error}
        onCancel={onExit}
      />
      <fieldset className="team-form-cover" disabled={saving}>
        <TeamCover team={{ type, cover: cover || undefined }} />
        <CoverPicker
          cover={cover}
          autoCover={teamCover({ type })}
          autoLabel={S.teams.autoCover}
          hint={S.teams.coverHint}
          onChange={setCover}
        />
      </fieldset>
      <div className="team-form-grid">
        <Card className="panel">
          <fieldset className="form min-w-0" disabled={saving}>
            <h2>{S.teams.details}</h2>
            <ProjectFieldInput
              field={PROJECT_FIELDS.name}
              value={name}
              onChange={setName}
              inputRef={nameInput}
              placeholder={S.teams.namePlaceholder}
              error={attempted && !name.trim() ? S.teams.nameError : null}
            />
            <Field label={S.teams.type} error={attempted && !type ? S.teams.typeError : null}>
              <NativeSelect
                ref={typeInput}
                value={type}
                required
                aria-required
                onChange={(event) => {
                  setType(isItemType(event.target.value) ? event.target.value : "");
                  setError(null);
                }}
              >
                <option value="">{S.teams.typePlaceholder}</option>
                {ITEM_TYPE_IDS.map((id) => (
                  <option key={id} value={id}>
                    {S.types[id]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <ProjectFieldInput
              field={{ ...PROJECT_FIELDS.description, label: S.common.description }}
              value={description}
              onChange={setDescription}
              placeholder={S.teams.descriptionPlaceholder}
            />
          </fieldset>
        </Card>
        <Card className="panel">
          <fieldset className="form min-w-0" disabled={saving} aria-label={S.teams.members}>
            <TeamMembersEditor
              members={members}
              onChange={setMembers}
              lead={lead}
              onLeadChange={setLeadAgentId}
              attempted={attempted}
              agents={agents}
              loading={loading}
              loadError={loadError}
              roleInputs={roleInputs}
            />
          </fieldset>
        </Card>
      </div>
    </form>
  );
}
