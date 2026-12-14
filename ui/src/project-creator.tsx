import { useEffect, useRef, useState } from "react";
import { RadioGroup } from "radix-ui";
import { S } from "../../src/strings";
import { ITEM_TYPE_IDS, isItemType } from "../../src/item-types.js";
import { projectFields, type ProjectFieldKey, type ProjectInput, type ProjectType } from "../../src/projects/project.js";
import { normalizeProject } from "../../src/projects/project-validation.js";
import { Card } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import { FormHeader } from "./builder/form-header";
import { ProjectFieldInput } from "./project-field-input";
import { useFormSubmit } from "./lib/use-form-submit";

const createCopy = { title: S.home.newProject, description: S.projects.description, saveLabel: S.projects.save };
const editCopy = { title: S.projects.detail.editTitle, description: S.projects.detail.editDescription, saveLabel: S.edit.save };

export function ProjectCreator({ initial, onSave, onExit, onDirtyChange }: {
  initial?: ProjectInput;
  onSave: (input: ProjectInput) => Promise<void>;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const copy = initial ? editCopy : createCopy;
  const [type, setType] = useState<ProjectType | null>(initial?.type ?? null);
  const [baseline] = useState<Partial<Record<ProjectFieldKey, string>>>(() => initial
    ? Object.fromEntries(projectFields(initial.type).map((field) => [field.key, initial[field.key] ?? ""])) : {});
  const [values, setValues] = useState(baseline);
  const [attempted, setAttempted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const nameError = attempted && !values.name?.trim();
  const { submit, saving, error, setError } = useFormSubmit(async () => {
    await onSave(normalizeProject({ ...values, type }));
    onExit();
  }, { invalid: S.projects.invalidError, storage: S.projects.saveError });

  useEffect(() => {
    onDirtyChange(Object.entries(values).some(([key, value]) => value.trim() !== (baseline[key as ProjectFieldKey] ?? "").trim()));
  }, [values, baseline, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function save() {
    if (!type || saving) return;
    setAttempted(true);
    setError(null);
    if (!values.name?.trim()) {
      nameInput.current?.focus();
      return;
    }
    await submit();
  }

  return <form className="builder" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <FormHeader {...copy}
      saving={saving} error={error} onCancel={onExit} showSave={type !== null} />
    <Card className="panel">
      <h2>{S.projects.type}</h2>
      {initial ? <Badge>{S.types[initial.type]}</Badge> : <RadioGroup.Root className="segmented-switch flex-wrap" aria-label={S.projects.type} value={type ?? ""}
        disabled={saving} onValueChange={(value) => {
          if (isItemType(value)) { setType(value); setError(null); }
        }}>
        {ITEM_TYPE_IDS.map((id) => <RadioGroup.Item key={id} value={id}>{S.types[id]}</RadioGroup.Item>)}
      </RadioGroup.Root>}
      {type && <fieldset className="form min-w-0" disabled={saving}>
        {projectFields(type).map((field) => <ProjectFieldInput key={field.key} field={field} value={values[field.key] ?? ""}
          onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
          inputRef={field.required ? nameInput : undefined} error={field.required && nameError ? S.projects.nameError : null} />)}
      </fieldset>}
    </Card>
  </form>;
}
