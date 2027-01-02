import { CollectionSearch, ScreenHeading } from "./screen-layout";
import { screenCopy } from "./screen-copy";
import { useId, useRef, useState } from "react";
import { Files, Plus } from "lucide-react";
import { S } from "../../src/strings";
import { hasControlCharacters } from "../../src/text-validation";
import {
  MAX_TEMPLATE_NAME,
  MAX_TEMPLATE_TEXT,
  type SavedTemplate,
  type TemplateInput,
} from "../../src/templates/template";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { EmptyState, Field, Hint } from "./shared";
import { ConfirmDialog } from "./delete-confirmation";
import { useFormSubmit } from "./lib/use-form-submit";

function TemplateForm({
  initial,
  saving,
  error,
  onSave,
  onCancel,
}: {
  initial?: SavedTemplate;
  saving: boolean;
  error: string | null;
  onSave: (input: TemplateInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [text, setText] = useState(initial?.text ?? "");
  const [submitted, setSubmitted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const normalizedName = name.replace(/\s+/g, " ").trim();
  const nameError = !normalizedName
    ? S.templates.nameRequired
    : hasControlCharacters(normalizedName)
      ? S.templates.nameInvalid
      : null;
  return (
    <form
      className="template-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (nameError) {
          nameInput.current?.focus();
          return;
        }
        if (!text.trim()) {
          textInput.current?.focus();
          return;
        }
        void onSave({ name: normalizedName, text });
      }}
    >
      <div className="template-form-heading">
        <h2>{initial ? screenCopy.templateEdit : screenCopy.templateDraft}</h2>
        <Hint>{screenCopy.templateHint}</Hint>
      </div>
      <fieldset disabled={saving} className="grid gap-4">
        <Field label={S.templates.name} error={submitted ? nameError : null}>
          <Input
            ref={nameInput}
            autoFocus
            required
            maxLength={MAX_TEMPLATE_NAME}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field
          label={S.templates.content}
          error={submitted && !text.trim() ? S.templates.textRequired : null}
        >
          <Textarea
            ref={textInput}
            required
            rows={10}
            placeholder={S.templates.contentHint}
            maxLength={MAX_TEMPLATE_TEXT}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        {error && <Hint error>{error}</Hint>}
        <div className="button-row">
          <Button type="submit">{initial ? S.templates.save : S.templates.add}</Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            {S.builder.cancel}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function FilesScreen({
  templates,
  loading,
  loadError,
  onRetry,
  onSave,
  onDelete,
}: {
  templates: SavedTemplate[];
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  onSave: (input: TemplateInput, id?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const cardId = useId();
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const matches = templates.filter(
    (item) =>
      item.id === editing ||
      `${item.name} ${item.text}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const [pendingDelete, setPendingDelete] = useState<SavedTemplate | null>(null);
  const {
    submit: save,
    saving,
    error: saveError,
    setError: setSaveError,
  } = useFormSubmit(
    async (input: TemplateInput) => {
      await onSave(input, editing || undefined);
      setEditing(null);
    },
    { invalid: S.templates.saveError, storage: S.templates.saveError },
  );
  const {
    submit: remove,
    saving: deleting,
    error: deleteError,
    setError: setDeleteError,
  } = useFormSubmit(
    async () => {
      if (!pendingDelete) return;
      await onDelete(pendingDelete.id);
      if (editing === pendingDelete.id) setEditing(null);
      setPendingDelete(null);
    },
    { invalid: S.templates.deleteError, storage: S.templates.deleteError },
  );
  function edit(id: string | null) {
    setSaveError(null);
    setEditing(id);
  }
  const form = (initial?: SavedTemplate) => (
    <TemplateForm
      key={initial?.id ?? "new"}
      initial={initial}
      saving={saving}
      error={saveError}
      onSave={save}
      onCancel={() => edit(null)}
    />
  );
  return (
    <div className="screen-page files-workspace">
      <ScreenHeading
        icon={Files}
        title={S.templates.title}
        description={S.templates.hint}
        actions={
          <Button disabled={saving || loading} onClick={() => edit("")}>
            <Plus aria-hidden="true" />
            {S.templates.addTitle}
          </Button>
        }
      />
      <div className="collection-toolbar">
        {!loading && !loadError && (
          <p className="hint">
            {screenCopy.templates}: {templates.length}
          </p>
        )}
        <CollectionSearch label={screenCopy.searchTemplates} value={query} onChange={setQuery} />
      </div>
      {!loading && !loadError && query && !matches.length && (
        <EmptyState>
          <Hint>{screenCopy.noMatches}</Hint>
        </EmptyState>
      )}
      {loadError && (
        <div>
          <Hint error>{S.templates.loadError}</Hint>
          <Button variant="outline" disabled={loading} onClick={onRetry}>
            {S.common.retry}
          </Button>
        </div>
      )}
      {editing === "" && <Card className="panel">{form()}</Card>}
      {!loading && !loadError && !templates.length && (
        <EmptyState>
          <Files aria-hidden="true" className="empty-icon" />
          <p>{S.templates.emptyAdd}</p>
        </EmptyState>
      )}
      <ul className="template-grid">
        {matches.map((template) => (
          <li
            key={template.id}
            className={editing === template.id ? "template-editing" : undefined}
          >
            <section aria-labelledby={`${cardId}-${encodeURIComponent(template.id)}`}>
              <Card className="panel">
                <Files className="template-icon" aria-hidden="true" />
                <h3 id={`${cardId}-${encodeURIComponent(template.id)}`}>{template.name}</h3>
                <Hint className="line-clamp-2">{template.text}</Hint>
                <div className="button-row">
                  <Button
                    variant="outline"
                    disabled={saving}
                    aria-expanded={editing === template.id}
                    onClick={() => edit(editing === template.id ? null : template.id)}
                  >
                    {S.common.edit}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={saving}
                    onClick={() => {
                      setDeleteError(null);
                      setPendingDelete(template);
                    }}
                  >
                    {S.common.remove}
                  </Button>
                </div>
                {editing === template.id && form(template)}
              </Card>
            </section>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={pendingDelete !== null}
        title={S.templates.deleteTitle}
        description={S.templates.deleteDescription}
        name={pendingDelete?.name}
        confirmLabel={S.common.remove}
        cancelLabel={S.builder.cancel}
        busy={deleting}
        error={deleteError}
        onClose={() => setPendingDelete(null)}
        onConfirm={() => {
          void remove();
        }}
      />
    </div>
  );
}
