import { screenCopy } from "../screen-copy";
import { useEffect, useMemo, useState } from "react";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { SavedProject } from "../../../src/projects/project.js";
import type { SavedTemplate } from "../../../src/templates/template.js";
import {
  MAX_SCHEDULE_NAME,
  MAX_SCHEDULE_PROMPT,
  type ScheduleView,
  type ScheduleSaveInput,
  type ScheduleTrigger,
} from "../../../src/schedules/schedule.js";
import {
  MAX_WATCH_PATH,
  MAX_WATCH_PATTERN,
  watchFolder,
  watchPattern,
} from "../../../src/schedules/watch-pattern.js";
import { triggerSummary } from "../../../src/schedules/trigger-summary.js";
import { MAX_CRON_LENGTH } from "../../../src/schedules/cron.js";
import { normalizeSchedule } from "../../../src/schedules/schedule-validation.js";
import { StorageError } from "../../../src/storage-result.js";
import {
  chooseScheduleFolder,
  notificationsSupported,
  scheduleKeychainAvailable,
} from "../lib/schedule-store";
import { MAX_WEBHOOK_URL, webhookSecret, webhookUrl } from "../../../src/schedules/webhook.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { DeleteConfirmation } from "../delete-confirmation";
import { Field, Hint, NativeSelect } from "../shared";
import { useFormSubmit } from "../lib/use-form-submit";
import { cronPreview } from "./cron-preview";

const text = S.schedules;
export interface ScheduleResources {
  agents: SavedAgent[];
  projects: SavedProject[];
  templates: SavedTemplate[];
  agentsLoading: boolean;
  projectsLoading: boolean;
  agentsError: boolean;
  projectsError: boolean;
  templatesLoading: boolean;
  templatesError: boolean;
}

export function ScheduleForm({
  initial,
  resources,
  toggling,
  onSave,
  onDelete,
  onBusyChange,
  onDirtyChange,
}: {
  initial?: ScheduleView;
  resources: ScheduleResources;
  toggling: boolean;
  onSave: (input: ScheduleSaveInput) => Promise<void>;
  onDelete: () => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const {
    agents,
    projects,
    templates,
    agentsLoading,
    projectsLoading,
    agentsError,
    projectsError,
    templatesLoading,
    templatesError,
  } = resources;
  const [name, setName] = useState(initial?.name ?? "");
  const [agentId, setAgentId] = useState(initial?.agentId ?? "");
  const [projectId, setProjectId] = useState(initial?.projectId ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [templateId, setTemplateId] = useState("");
  const [file, setFile] = useState(initial?.output?.file ?? "");
  const [notify, setNotify] = useState(initial?.output?.notify ?? false);
  const [url, setUrl] = useState(initial?.output?.webhook?.url ?? "");
  const [secret, setSecret] = useState("");
  const [removeSecret, setRemoveSecret] = useState(false);
  const [keychainAvailable, setKeychainAvailable] = useState<boolean>();
  const [webhookSaveError, setWebhookSaveError] = useState<string>();
  const hasSecret = !!initial?.output?.webhook?.hasSecret && !removeSecret;
  const [supported, setSupported] = useState<boolean>();
  const [fileError, setFileError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void notificationsSupported()
      .then((value) => {
        if (!cancelled) setSupported(value);
      })
      .catch(() => {
        if (!cancelled) setSupported(false);
      });
    void scheduleKeychainAvailable()
      .then((value) => {
        if (!cancelled) setKeychainAvailable(value);
      })
      .catch(() => {
        if (!cancelled) setKeychainAvailable(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [kind, setKind] = useState<ScheduleTrigger["kind"]>(initial?.trigger.kind ?? "interval");
  const [every, setEvery] = useState(
    String(initial?.trigger.kind === "interval" ? initial.trigger.every : 1),
  );
  const [unit, setUnit] = useState<"minutes" | "hours" | "days">(
    initial?.trigger.kind === "interval" ? initial.trigger.unit : "hours",
  );
  const [expression, setExpression] = useState(
    initial?.trigger.kind === "cron" ? initial.trigger.expression : "0 9 * * *",
  );
  const [folder, setFolder] = useState(
    initial?.trigger.kind === "watch" ? initial.trigger.folder : "",
  );
  const [pattern, setPattern] = useState(
    initial?.trigger.kind === "watch" ? (initial.trigger.pattern ?? "") : "",
  );
  const [folderTouched, setFolderTouched] = useState(false);
  const [patternTouched, setPatternTouched] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [chooseError, setChooseError] = useState(false);
  async function chooseFolder() {
    setChoosing(true);
    setChooseError(false);
    try {
      const selected = await chooseScheduleFolder();
      if (selected !== undefined) {
        setFolder(selected);
        setSaved(false);
      }
    } catch {
      setChooseError(true);
    } finally {
      setChoosing(false);
    }
  }
  let folderError: string | undefined;
  let patternError: string | undefined;
  if (kind === "watch") {
    try {
      watchFolder(folder);
    } catch {
      folderError = text.watch.folderInvalid;
    }
    try {
      watchPattern(pattern);
    } catch {
      patternError = text.watch.patternInvalid;
    }
  }
  const [saved, setSaved] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const draft = {
    name,
    agentId,
    projectId,
    prompt,
    enabled,
    file,
    notify,
    url,
    secret,
    removeSecret,
    trigger:
      kind === "interval"
        ? { kind, every, unit }
        : kind === "watch"
          ? { kind, folder, pattern }
          : { kind, expression },
  };
  const [baseline, setBaseline] = useState(draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  useEffect(() => {
    const enabled = initial?.enabled ?? true;
    setEnabled(enabled);
    setBaseline((current) => ({ ...current, enabled }));
  }, [initial?.enabled]);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const agent = agents.find((item) => item.id === agentId);
  const project = projects.find((item) => item.id === projectId);
  const agentDeleted = !!agentId && !agentsLoading && !agentsError && !agent;
  const projectDeleted = !!projectId && !projectsLoading && !projectsError && !project;
  const preview = useMemo(() => cronPreview(expression), [expression]);
  const trigger: ScheduleTrigger =
    kind === "interval"
      ? { kind, every: Number(every), unit }
      : kind === "watch"
        ? { kind, folder, pattern }
        : { kind, expression };
  let input: ScheduleSaveInput | undefined;
  let urlError: string | undefined;
  let secretError: string | undefined;
  let checkedUrl: string | undefined;
  let checkedSecret: string | undefined;
  try {
    checkedUrl = webhookUrl(url);
  } catch {
    urlError = text.webhook.invalidUrl;
  }
  if (url && secret) {
    try {
      checkedSecret = webhookSecret(secret);
    } catch {
      secretError = text.webhook.invalidSecret;
    }
  }
  try {
    input = normalizeSchedule({
      name,
      agentId,
      ...(projectId ? { projectId } : {}),
      prompt,
      enabled,
      trigger,
    });
  } catch {}
  if (input) {
    const outputFile = project?.localPath ? file.trim() : "";
    if (outputFile || notify || checkedUrl)
      input.output = {
        ...(outputFile ? { file: outputFile } : {}),
        ...(notify ? { notify: true } : {}),
        ...(checkedUrl
          ? {
              webhook: {
                url: checkedUrl,
                ...(checkedSecret
                  ? { secret: checkedSecret }
                  : removeSecret
                    ? { secret: null }
                    : {}),
              },
            }
          : {}),
      };
  }
  const valid =
    !!input &&
    !!agent &&
    (!projectId || !!project) &&
    !agentsLoading &&
    !projectsLoading &&
    !agentsError &&
    !projectsError &&
    (kind !== "cron" || preview !== null) &&
    !urlError &&
    !secretError &&
    (!secret || !url || keychainAvailable === true);
  const { submit, saving, error } = useFormSubmit(
    async (input: ScheduleSaveInput) => {
      setFileError(undefined);
      setWebhookSaveError(undefined);
      try {
        await onSave(input);
      } catch (error) {
        if (error instanceof StorageError) {
          const messages: Record<string, string> = {
            "output.file": text.output.invalidFile,
            "output.webhook.url": text.webhook.invalidUrl,
            "output.webhook.secret": text.webhook.invalidSecret,
            keychain: text.webhook.keychainSaveError,
          };
          const message = messages[error.code === "keychain" ? error.code : (error.field ?? "")];
          if (error.field === "output.file") setFileError(message);
          else setWebhookSaveError(message);
          if (error.code === "keychain") throw new StorageError("storage");
        }
        throw error;
      }
      setName(input.name);
      if (input.trigger.kind === "cron") setExpression(input.trigger.expression);
      if (input.trigger.kind === "watch") {
        setFolder(input.trigger.folder);
        setPattern(input.trigger.pattern ?? "");
      }
      setSecret("");
      setRemoveSecret(false);
      setBaseline({
        ...draft,
        secret: "",
        removeSecret: false,
        name: input.name,
        trigger:
          input.trigger.kind === "interval"
            ? { ...input.trigger, every: String(input.trigger.every) }
            : input.trigger.kind === "watch"
              ? { ...input.trigger, pattern: input.trigger.pattern ?? "" }
              : input.trigger,
      });
      if (input.trigger.kind === "interval") setEvery(String(input.trigger.every));
      setSaved(true);
    },
    { invalid: text.invalidError, storage: text.saveError },
  );
  const {
    submit: remove,
    saving: deleting,
    error: deleteError,
    setError: setDeleteError,
  } = useFormSubmit(
    async () => {
      await onDelete();
      setDeleteOpen(false);
    },
    { invalid: text.deleteError, storage: text.deleteError },
  );
  useEffect(() => {
    onBusyChange(saving || deleting);
    return () => onBusyChange(false);
  }, [saving, deleting, onBusyChange]);
  const browser = !!window.loom?.isWebBrowser;
  const disabled = saving || deleting || toggling;
  return (
    <>
      <form
        className="form schedule-form"
        onChange={() => setSaved(false)}
        onSubmit={(event) => {
          event.preventDefault();
          setSaveAttempted(true);
          if (valid && input && !disabled) void submit(input);
        }}
      >
        <fieldset className="form automation-fields" disabled={disabled}>
          <legend className="automation-legend">{screenCopy.scheduleTask}</legend>
          <Field label={text.form.name}>
            <Input
              required
              maxLength={MAX_SCHEDULE_NAME}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {(agentsLoading || projectsLoading) && <Hint>{text.resourcesLoading}</Hint>}
          {(agentsError || projectsError) && <Hint error>{text.resourcesError}</Hint>}
          <Field label={text.form.agent} error={agentDeleted ? text.agentDeleted : undefined}>
            <NativeSelect
              required
              value={agent?.id ?? ""}
              disabled={disabled || agentsLoading || agentsError}
              onChange={(event) => setAgentId(event.target.value)}
            >
              <option value="">{text.chooseAgent}</option>
              {agents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.identity.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label={text.form.project} error={projectDeleted ? text.projectDeleted : undefined}>
            <NativeSelect
              value={project?.id ?? (projectId ? "__missing__" : "")}
              disabled={
                disabled || projectsLoading || projectsError || (browser && !!initial?.output?.file)
              }
              onChange={(event) => setProjectId(event.target.value)}
            >
              {!!projectId && !project && (
                <option value="__missing__" disabled>
                  {text.chooseProject}
                </option>
              )}
              <option value="">{text.noProject}</option>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field
            label={text.form.pickTemplate}
            error={templatesError ? S.templates.loadError : undefined}
          >
            <NativeSelect
              value={templateId}
              disabled={disabled || templatesLoading || templatesError}
              onChange={(event) => {
                const id = event.target.value;
                setTemplateId(id);
                const template = templates.find((item) => item.id === id);
                if (template) setPrompt(template.text);
              }}
            >
              <option value="">
                {templateId ? text.form.clearTemplate : text.form.pickTemplate}
              </option>
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
          <Field label={text.form.task} hint={text.form.taskHint}>
            <Textarea
              required
              rows={6}
              maxLength={MAX_SCHEDULE_PROMPT}
              placeholder={text.form.taskPlaceholder}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </Field>
          <fieldset className="form">
            <legend>{text.form.trigger}</legend>
            <Tabs
              value={kind}
              onValueChange={(value) => {
                if (value === "interval" || value === "cron" || value === "watch") {
                  setKind(value);
                  setSaved(false);
                }
              }}
            >
              <TabsList aria-label={text.form.trigger}>
                <TabsTrigger
                  value="interval"
                  disabled={disabled || (browser && initial?.trigger.kind === "watch")}
                >
                  {text.interval}
                </TabsTrigger>
                <TabsTrigger
                  value="cron"
                  disabled={disabled || (browser && initial?.trigger.kind === "watch")}
                >
                  {text.cron}
                </TabsTrigger>
                <TabsTrigger
                  value="watch"
                  disabled={disabled || (browser && initial?.trigger.kind !== "watch")}
                >
                  {text.watch.title}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="interval">
                <div className="schedule-interval">
                  <span>{text.every}</span>
                  <Input
                    type="number"
                    min={1}
                    max={999}
                    step={1}
                    required
                    aria-label={text.intervalNumber}
                    value={every}
                    onChange={(event) => setEvery(event.target.value)}
                  />
                  <NativeSelect
                    aria-label={text.intervalUnit}
                    value={unit}
                    onChange={(event) => setUnit(event.target.value as typeof unit)}
                  >
                    {(["minutes", "hours", "days"] as const).map((unit) => (
                      <option key={unit} value={unit}>
                        {text.units[unit]}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </TabsContent>
              <TabsContent value="cron">
                <Field
                  label={text.cronExpression}
                  hint={text.cronHint}
                  error={preview === null ? text.cronInvalid : undefined}
                >
                  <Input
                    className="font-mono"
                    maxLength={MAX_CRON_LENGTH}
                    value={expression}
                    onChange={(event) => setExpression(event.target.value)}
                  />
                </Field>
                {preview && <Hint aria-live="polite">{preview}</Hint>}
              </TabsContent>
              <TabsContent value="watch" className="form">
                <Field
                  label={text.watch.folder}
                  hint={browser ? S.browserAccess.desktopOnly : undefined}
                  error={folderTouched || saveAttempted ? folderError : undefined}
                >
                  <Input
                    readOnly={browser}
                    value={folder}
                    maxLength={MAX_WATCH_PATH}
                    onBlur={() => setFolderTouched(true)}
                    onChange={(event) => setFolder(event.target.value)}
                  />
                </Field>
                <Button
                  type="button"
                  variant="outline"
                  className="self-start"
                  disabled={disabled || choosing || window.loom?.isWebBrowser}
                  onClick={() => {
                    void chooseFolder();
                  }}
                >
                  {text.watch.choose}
                </Button>
                {chooseError && <Hint error>{text.watch.chooseError}</Hint>}
                <Field
                  label={text.watch.pattern}
                  hint={text.watch.patternHint}
                  error={patternTouched || saveAttempted ? patternError : undefined}
                >
                  <Input
                    value={pattern}
                    maxLength={MAX_WATCH_PATTERN}
                    onBlur={() => setPatternTouched(true)}
                    placeholder={text.watch.placeholder}
                    onChange={(event) => setPattern(event.target.value)}
                  />
                </Field>
                <Hint>{text.watch.hint}</Hint>
                {!folderError && !patternError && (
                  <Hint aria-live="polite">
                    {triggerSummary(
                      {
                        kind: "watch",
                        folder: folder.trim(),
                        pattern: pattern.trim() || undefined,
                      },
                      cronPreview,
                    )}
                  </Hint>
                )}
              </TabsContent>
            </Tabs>
          </fieldset>
          <fieldset className="form">
            <legend>{text.output.title}</legend>
            <Field
              label={text.output.file}
              hint={
                browser
                  ? S.browserAccess.desktopOnly
                  : project?.localPath
                    ? text.output.fileHint
                    : text.output.noFolder
              }
              error={fileError}
            >
              <Input
                readOnly={browser}
                value={file}
                placeholder={text.output.placeholder}
                disabled={!project?.localPath}
                onChange={(event) => {
                  setFile(event.target.value);
                  setFileError(undefined);
                }}
              />
            </Field>
            <Field label={text.output.notify} hint={text.output.privacy}>
              <Switch
                checked={notify}
                disabled={!supported}
                onChange={(event) => setNotify(event.target.checked)}
              />
            </Field>
            {supported === false && <Hint>{text.output.unsupported}</Hint>}
            <Field
              label={text.webhook.url}
              hint={browser ? S.browserAccess.desktopOnly : text.webhook.hint}
              error={urlError}
            >
              <Input
                readOnly={browser}
                value={url}
                maxLength={MAX_WEBHOOK_URL}
                onChange={(event) => {
                  setUrl(event.target.value);
                  setWebhookSaveError(undefined);
                  if (!event.target.value) {
                    setSecret("");
                    setRemoveSecret(false);
                  }
                }}
              />
            </Field>
            <Field
              label={text.webhook.secret}
              hint={
                browser
                  ? S.browserAccess.desktopOnly
                  : url
                    ? text.webhook.secretHint
                    : text.webhook.urlRequired
              }
              error={secretError}
            >
              <Input
                readOnly={browser}
                type="password"
                autoComplete="new-password"
                value={secret}
                disabled={!url || keychainAvailable !== true}
                placeholder={hasSecret ? text.webhook.savedSecret : undefined}
                onChange={(event) => {
                  setSecret(event.target.value);
                  setWebhookSaveError(undefined);
                }}
              />
            </Field>
            {hasSecret && (
              <Button
                type="button"
                variant="ghost"
                disabled={browser || !url}
                onClick={() => {
                  setSecret("");
                  setRemoveSecret(true);
                  setSaved(false);
                  setWebhookSaveError(undefined);
                }}
              >
                {text.webhook.removeSecret}
              </Button>
            )}
            {keychainAvailable === false && <Hint>{text.webhook.unavailable}</Hint>}
            {webhookSaveError && <Hint error>{webhookSaveError}</Hint>}
          </fieldset>
          <Field label={text.form.enabled} hint={text.form.enabledHint}>
            <Switch checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          </Field>
          <div className="button-row">
            <Button type="submit" disabled={!valid || disabled}>
              {text.form.save}
            </Button>
            {initial && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
              >
                {text.form.delete}
              </Button>
            )}
          </div>
        </fieldset>
        {error && <Hint error>{error}</Hint>}
        {saved && <Hint role="status">{text.saved}</Hint>}
      </form>
      {initial && (
        <DeleteConfirmation
          open={deleteOpen}
          title={text.deleteTitle(initial.name)}
          description={text.deleteDescription}
          confirmLabel={text.form.delete}
          cancelLabel={S.builder.cancel}
          deleting={deleting}
          error={deleteError}
          onClose={() => setDeleteOpen(false)}
          onConfirm={() => {
            void remove();
          }}
        />
      )}
    </>
  );
}
