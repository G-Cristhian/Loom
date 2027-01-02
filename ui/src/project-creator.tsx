import { useEffect, useId, useRef, useState } from "react";
import { RadioGroup } from "radix-ui";
import { ArrowRight } from "lucide-react";
import { S } from "../../src/strings";
import { ITEM_TYPE_IDS, isItemType } from "../../src/item-types.js";
import {
  projectFields,
  type ProjectFieldKey,
  type ProjectInput,
  type ProjectType,
} from "../../src/projects/project.js";
import { normalizeProject } from "../../src/projects/project-validation.js";
import { Card } from "./components/ui/card";
import { FormHeader } from "./builder/form-header";
import { PROJECT_ICONS, ProjectCard, ProjectCover } from "./projects/project-card";
import { ProjectFieldInput } from "./project-field-input";
import { Breadcrumb } from "./shared";
import { projectPath } from "./lib/hash-router";
import { useFormSubmit } from "./lib/use-form-submit";

export function ProjectCreator({
  initial,
  onSave,
  onExit,
  onDirtyChange,
}: {
  initial?: ProjectInput & { id: string };
  onSave: (input: ProjectInput) => Promise<void>;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [type, setType] = useState<ProjectType | null>(initial?.type ?? null);
  const [baseline] = useState<Partial<Record<ProjectFieldKey, string>>>(() =>
    initial
      ? Object.fromEntries(
          projectFields(initial.type).map((field) => [field.key, initial[field.key] ?? ""]),
        )
      : {},
  );
  const [values, setValues] = useState(baseline);
  const [attempted, setAttempted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const nameError = attempted && !values.name?.trim();
  const { submit, saving, error, setError } = useFormSubmit(
    async () => {
      await onSave(normalizeProject({ ...values, type }));
      onExit();
    },
    { invalid: S.projects.invalidError, storage: S.projects.saveError },
  );

  useEffect(() => {
    onDirtyChange(
      Object.entries(values).some(
        ([key, value]) => value.trim() !== (baseline[key as ProjectFieldKey] ?? "").trim(),
      ),
    );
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
  const draft = type && {
    ...Object.fromEntries(projectFields(type).map(({ key }) => [key, values[key] ?? ""])),
    type,
    name: values.name ?? "",
  };

  return (
    <form
      className="builder project-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Breadcrumb
        href="#/projects"
        label={S.nav.projects}
        name={initial ? S.common.edit : S.home.newProject}
        parent={initial && { name: initial.name, href: projectPath(initial.id) }}
      />
      <FormHeader
        title={initial ? S.projects.detail.editTitle : S.home.newProject}
        badge={initial && S.types[initial.type]}
        saveLabel={initial ? S.edit.save : S.projects.save}
        saving={saving}
        error={error}
        onCancel={onExit}
        showSave={type !== null}
      />
      {!initial && (
        <>
          {!type && (
            <p id={hintId} className="type-hint">
              {S.projects.chooseType}
            </p>
          )}
          <RadioGroup.Root
            className={type ? "type-tabs" : "type-cards"}
            aria-label={S.projects.type}
            aria-describedby={type ? undefined : hintId}
            value={type ?? ""}
            disabled={saving}
            onValueChange={(value) => {
              if (isItemType(value)) {
                setType(value);
                setError(null);
              }
            }}
          >
            {ITEM_TYPE_IDS.map((id) => {
              const Icon = PROJECT_ICONS[id];
              return (
                <RadioGroup.Item
                  key={id}
                  value={id}
                  aria-label={S.types[id]}
                  aria-describedby={type ? undefined : `${hintId}-${id}`}
                >
                  {!type && <ProjectCover type={id} />}
                  <span className="type-name">
                    <span className={type ? "tab-icon" : "row-icon"}>
                      <Icon aria-hidden="true" />
                    </span>
                    {S.types[id]}
                  </span>
                  {!type && (
                    <>
                      <span id={`${hintId}-${id}`} className="type-text">
                        {S.projects.typeHints[id]}
                      </span>
                      <ArrowRight aria-hidden="true" className="type-arrow" />
                    </>
                  )}
                </RadioGroup.Item>
              );
            })}
          </RadioGroup.Root>
        </>
      )}
      {type && draft && (
        <div className="project-form-grid">
          <Card className="panel">
            <fieldset className="form min-w-0" disabled={saving}>
              {projectFields(type).map((field) => (
                <ProjectFieldInput
                  key={field.key}
                  field={field}
                  value={values[field.key] ?? ""}
                  onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
                  inputRef={field.required ? nameInput : undefined}
                  error={field.required && nameError ? S.projects.nameError : null}
                />
              ))}
            </fieldset>
          </Card>
          <aside aria-label={S.projects.list.preview}>
            <ProjectCard project={draft} />
          </aside>
        </div>
      )}
    </form>
  );
}
