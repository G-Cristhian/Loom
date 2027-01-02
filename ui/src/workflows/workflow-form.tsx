import { screenCopy } from "../screen-copy";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { SavedProject } from "../../../src/projects/project.js";
import {
  MAX_WORKFLOW_NAME,
  MAX_WORKFLOW_PROMPT,
  MAX_WORKFLOW_STEPS,
  type SavedWorkflow,
  type WorkflowInput,
  type WorkflowStep,
} from "../../../src/workflows/workflow.js";
import {
  normalizeWorkflow,
  normalizeWorkflowCondition,
  workflowParallelErrors,
  workflowName,
  workflowPrompt,
} from "../../../src/workflows/workflow-validation.js";
import { StorageError } from "../../../src/storage-result.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { CheckRow, Field, Hint, NativeSelect, RetryHint } from "../shared";
import { useFormSubmit } from "../lib/use-form-submit";
import { parallelGroups } from "../../../src/workflows/parallel-groups.js";
import { WorkflowGroup } from "./workflow-group";
import { ConditionEditor, ConditionLabel } from "./workflow-condition";

const text = S.workflows;
export interface WorkflowResources {
  agents: SavedAgent[];
  projects: SavedProject[];
  agentsLoading: boolean;
  projectsLoading: boolean;
  agentsError: boolean;
  projectsError: boolean;
  onRetry: () => void;
}
const blankStep = (): WorkflowStep => ({
  id: crypto.randomUUID(),
  agentId: "",
  prompt: "",
  pauseForReview: false,
});
function invalid(value: string, normalize: (value: unknown) => string): boolean {
  try {
    normalize(value);
    return false;
  } catch {
    return true;
  }
}
function draftSnapshot(input: WorkflowInput): string {
  return JSON.stringify({
    name: input.name.trim(),
    steps: input.steps.map((step) => ({
      id: step.id,
      agentId: step.agentId,
      ...(step.projectId === undefined ? {} : { projectId: step.projectId }),
      prompt: step.prompt,
      pauseForReview: step.pauseForReview,
      ...(step.parallel ? { parallel: true } : {}),
      ...(step.condition === undefined
        ? {}
        : {
            condition: {
              mode: step.condition.mode,
              pattern: step.condition.pattern.trim(),
              ignoreCase: step.condition.ignoreCase,
              onMatch: step.condition.onMatch,
              ...(step.condition.onNoMatch === undefined
                ? {}
                : { onNoMatch: step.condition.onNoMatch }),
            },
          }),
    })),
  });
}

export function WorkflowForm({
  initial,
  resources,
  onSave,
  onDelete,
  onDirtyChange,
  deleteDisabled = false,
}: {
  deleteDisabled?: boolean;
  initial?: SavedWorkflow;
  resources: WorkflowResources;
  onSave: (input: WorkflowInput) => Promise<void>;
  onDelete: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<WorkflowInput>(() => ({
    name: initial?.name ?? "",
    steps: initial?.steps ?? [blankStep()],
  }));
  const [baseline, setBaseline] = useState(() => draftSnapshot(draft));
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState(false);
  const [announcement, setAnnouncement] = useState({ message: "", sequence: 0 });
  const form = useRef<HTMLFormElement>(null);
  const stepElements = useRef(new Map<string, HTMLFieldSetElement>());
  const focusStep = useRef<{
    id: string;
    direction?: -1 | 1;
    target?: "pattern" | "add" | "parallel";
  } | null>(null);
  const { agents, projects, agentsLoading, projectsLoading, agentsError, projectsError } =
    resources;
  const resourcesUnavailable = agentsLoading || projectsLoading || agentsError || projectsError;
  const keptAgents = new Set(initial?.steps.map((step) => step.agentId));
  const keptProjects = new Set(
    initial?.steps.flatMap((step) => (step.projectId ? [step.projectId] : [])),
  );
  const nameInvalid = invalid(draft.name, workflowName);
  const { stepIds, groups, parallelErrors, joinErrors } = useMemo(() => {
    const stepIds = draft.steps.map((step) => step.id);
    const groups = parallelGroups(draft.steps);
    const parallelErrors = workflowParallelErrors(draft.steps, stepIds);
    const joinErrors = draft.steps.map((step, index) =>
      step.parallel || index === draft.steps.length - 1
        ? []
        : workflowParallelErrors(
            draft.steps.map((item, position) =>
              position === index ? { ...item, parallel: true } : item,
            ),
            stepIds,
          ).filter(
            (error) =>
              !parallelErrors.some(
                (existing) => existing.field === error.field && existing.message === error.message,
              ),
          ),
    );
    return { stepIds, groups, parallelErrors, joinErrors };
  }, [draft.steps]);
  const routeStarts = groups.map(({ start }) => stepIds[start]);
  const conditionErrors = draft.steps.map((step, index) => {
    if (!step.condition) return undefined;
    try {
      normalizeWorkflowCondition(step.condition, index, stepIds);
    } catch (error) {
      if (error instanceof StorageError) return error;
    }
    return parallelErrors.find((error) => error.field?.startsWith(`steps.${index}.condition`));
  });
  const stepErrors = draft.steps.map((step) => ({
    agent: !agents.some((agent) => agent.id === step.agentId) && !keptAgents.has(step.agentId),
    project:
      !!step.projectId &&
      !projects.some((project) => project.id === step.projectId) &&
      !keptProjects.has(step.projectId),
    prompt: invalid(step.prompt, workflowPrompt),
  }));
  const valid =
    !nameInvalid &&
    !stepErrors.some((error) => error.agent || error.project || error.prompt) &&
    !conditionErrors.some(Boolean) &&
    !parallelErrors.length;
  const dirty = draftSnapshot(draft) !== baseline;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useLayoutEffect(() => {
    if (focusStep.current) {
      const { id, direction, target } = focusStep.current;
      const fieldset = stepElements.current.get(id);
      const button =
        direction === undefined
          ? null
          : fieldset?.querySelector<HTMLButtonElement>(`[data-move-direction="${direction}"]`);
      const focusTarget =
        target &&
        fieldset?.querySelector<HTMLElement>(
          target === "parallel"
            ? '[data-parallel] [role="checkbox"]'
            : `[data-condition-${target}]`,
        );
      (focusTarget || (button && !button.disabled ? button : fieldset))?.focus();
      focusStep.current = null;
    }
  }, [draft.steps]);
  useEffect(() => {
    if (attempt) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);
  const { submit, saving, error, setError } = useFormSubmit(
    async () => {
      const input = normalizeWorkflow(draft);
      await onSave(input);
      setDraft(input);
      setBaseline(draftSnapshot(input));
      setSaved(true);
    },
    { invalid: text.invalidError, storage: text.saveError },
  );

  function change(next: WorkflowInput) {
    setDraft(next);
    setSaved(false);
    setError(null);
  }
  function updateStep(id: string, changes: Partial<WorkflowStep>) {
    change({
      ...draft,
      steps: draft.steps.map((step) => (step.id === id ? { ...step, ...changes } : step)),
    });
  }
  function move(index: number, direction: -1 | 1) {
    const to = index + direction;
    if (to < 0 || to >= draft.steps.length) return;
    const steps = [...draft.steps];
    [steps[index], steps[to]] = [steps[to], steps[index]];
    focusStep.current = { id: steps[to].id, direction };
    change({ ...draft, steps });
    setAnnouncement((current) => ({
      message: text.moved(index + 1, to + 1),
      sequence: current.sequence + 1,
    }));
  }
  return (
    <form
      ref={form}
      className="form schedule-form workflow-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (saving || resourcesUnavailable) return;
        setAttempt((current) => current + 1);
        if (valid) void submit();
      }}
    >
      <h2>{screenCopy.workflowSteps}</h2>
      {(agentsLoading || projectsLoading) && <Hint>{text.resourcesLoading}</Hint>}
      {(agentsError || projectsError) && (
        <RetryHint onRetry={resources.onRetry}>{text.resourcesError}</RetryHint>
      )}
      <fieldset className="form" disabled={saving}>
        <Field
          label={text.form.name}
          error={attempt && nameInvalid ? text.nameError(MAX_WORKFLOW_NAME) : undefined}
        >
          <Input
            required
            maxLength={MAX_WORKFLOW_NAME}
            value={draft.name}
            onChange={(event) => change({ ...draft, name: event.target.value })}
          />
        </Field>
        <Hint>{text.pauseHint}</Hint>
        {groups.map(({ start, end }) => (
          <WorkflowGroup key={draft.steps[start].id} start={start} end={end}>
            {draft.steps.slice(start, end + 1).map((step, offset) => {
              const index = start + offset;
              const parallelError = parallelErrors.find(
                (error) => error.field === `steps.${index}.parallel`,
              );
              const pauseError = parallelErrors.find(
                (error) => error.field === `steps.${index}.pauseForReview`,
              );
              const joinError = joinErrors[index][0];
              const joinHintId = `parallel-join-${step.id}`;
              const parallelErrorId = `parallel-error-${step.id}`;
              const agentMissing =
                !!step.agentId &&
                !agentsLoading &&
                !agentsError &&
                !agents.some((agent) => agent.id === step.agentId);
              const projectMissing =
                !!step.projectId &&
                !projectsLoading &&
                !projectsError &&
                !projects.some((project) => project.id === step.projectId);
              return (
                <Card key={step.id} className="panel">
                  <fieldset
                    className="form"
                    tabIndex={-1}
                    aria-invalid={parallelError || pauseError ? true : undefined}
                    ref={(node) => {
                      if (node) stepElements.current.set(step.id, node);
                      else stepElements.current.delete(step.id);
                    }}
                  >
                    <legend className="mb-3 text-lg font-semibold">{text.step(index + 1)}</legend>
                    {step.condition && (
                      <ConditionLabel condition={step.condition} index={index} stepIds={stepIds} />
                    )}
                    <div className="button-row">
                      <Button
                        type="button"
                        variant="outline"
                        aria-label={text.moveStepUp(index + 1)}
                        data-move-direction={-1}
                        disabled={index === 0}
                        onClick={() => move(index, -1)}
                      >
                        {text.moveUp}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        aria-label={text.moveStepDown(index + 1)}
                        data-move-direction={1}
                        disabled={index === draft.steps.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        {text.moveDown}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={text.removeStepLabel(index + 1)}
                        disabled={draft.steps.length === 1}
                        onClick={() => {
                          focusStep.current = {
                            id: draft.steps[index + 1]?.id ?? draft.steps[index - 1]?.id,
                          };
                          change({
                            ...draft,
                            steps: draft.steps.filter((item) => item.id !== step.id),
                          });
                        }}
                      >
                        {text.removeStep}
                      </Button>
                    </div>
                    <Field
                      label={text.form.agent(index + 1)}
                      error={attempt && stepErrors[index].agent ? text.chooseAgent : undefined}
                      hint={agentMissing ? text.agentDeleted : undefined}
                    >
                      <NativeSelect
                        required
                        value={step.agentId}
                        disabled={agentsLoading || agentsError}
                        onChange={(event) => updateStep(step.id, { agentId: event.target.value })}
                      >
                        <option value="">{text.chooseAgent}</option>
                        {step.agentId && !agents.some((agent) => agent.id === step.agentId) && (
                          <option value={step.agentId} disabled>
                            {agentMissing ? text.missingAgent(step.agentId) : text.chooseAgent}
                          </option>
                        )}
                        {agents.map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agent.identity.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field
                      label={text.form.project(index + 1)}
                      hint={projectMissing ? text.projectDeleted : undefined}
                      error={attempt && stepErrors[index].project ? text.projectError : undefined}
                    >
                      <NativeSelect
                        value={step.projectId ?? ""}
                        disabled={projectsLoading || projectsError}
                        onChange={(event) => {
                          const { projectId: _previous, ...withoutProject } = step;
                          const next = event.target.value
                            ? { ...withoutProject, projectId: event.target.value }
                            : withoutProject;
                          change({
                            ...draft,
                            steps: draft.steps.map((item) => (item.id === step.id ? next : item)),
                          });
                        }}
                      >
                        <option value="">{text.noProject}</option>
                        {step.projectId &&
                          !projects.some((project) => project.id === step.projectId) && (
                            <option value={step.projectId} disabled>
                              {projectMissing
                                ? text.missingProject(step.projectId)
                                : text.chooseProject}
                            </option>
                          )}
                        {projects.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>
                    <Field
                      label={text.form.prompt(index + 1)}
                      hint={
                        start === 0
                          ? end > start
                            ? text.parallel.firstOutputHint
                            : text.firstOutputHint
                          : text.outputHint
                      }
                      error={
                        attempt && stepErrors[index].prompt
                          ? text.promptError(MAX_WORKFLOW_PROMPT)
                          : undefined
                      }
                    >
                      <Textarea
                        required
                        rows={5}
                        maxLength={MAX_WORKFLOW_PROMPT}
                        value={step.prompt}
                        onChange={(event) => updateStep(step.id, { prompt: event.target.value })}
                      />
                    </Field>
                    {(index < draft.steps.length - 1 || step.parallel) && (
                      <div className="form" data-parallel>
                        <CheckRow
                          label={text.parallel.toggle(index + 1)}
                          checked={!!step.parallel}
                          disabled={!step.parallel && !!joinError}
                          describedBy={
                            [joinError && joinHintId, parallelError && parallelErrorId]
                              .filter(Boolean)
                              .join(" ") || undefined
                          }
                          onCheckedChange={(parallel) => {
                            focusStep.current = { id: step.id, target: "parallel" };
                            const { parallel: _parallel, ...withoutParallel } = step;
                            change({
                              ...draft,
                              steps: draft.steps.map((item) =>
                                item.id === step.id
                                  ? { ...withoutParallel, ...(parallel ? { parallel: true } : {}) }
                                  : item,
                              ),
                            });
                          }}
                        />
                        {joinError && <Hint id={joinHintId}>{joinError.message}</Hint>}
                        {parallelError && (
                          <Hint id={parallelErrorId} error>
                            {parallelError.message}
                          </Hint>
                        )}
                      </div>
                    )}
                    <CheckRow
                      label={text.form.pause(index + 1)}
                      checked={step.pauseForReview}
                      disabled={index < end && !step.pauseForReview}
                      onCheckedChange={(pauseForReview) => updateStep(step.id, { pauseForReview })}
                    />
                    {index < end && <Hint>{text.parallel.pauseHint}</Hint>}
                    {pauseError && <Hint error>{pauseError.message}</Hint>}
                    {start < end && index > 0 && <Hint>{text.parallel.conditionHint}</Hint>}
                    {step.condition ? (
                      <ConditionEditor
                        condition={step.condition}
                        index={index}
                        stepIds={stepIds}
                        routeStarts={routeStarts}
                        error={attempt || index > start ? conditionErrors[index] : undefined}
                        onChange={(condition) => updateStep(step.id, { condition })}
                        onRemove={() => {
                          focusStep.current = { id: step.id, target: "add" };
                          const { condition: _condition, ...withoutCondition } = step;
                          change({
                            ...draft,
                            steps: draft.steps.map((item) =>
                              item.id === step.id ? withoutCondition : item,
                            ),
                          });
                        }}
                      />
                    ) : (
                      index > 0 &&
                      index === start && (
                        <Button
                          type="button"
                          variant="outline"
                          className="self-start"
                          data-condition-add
                          onClick={() => {
                            focusStep.current = { id: step.id, target: "pattern" };
                            updateStep(step.id, {
                              condition: {
                                mode: "text",
                                pattern: "",
                                ignoreCase: true,
                                onMatch: draft.steps[end + 1]?.id ?? "end",
                              },
                            });
                          }}
                        >
                          {text.condition.add}
                        </Button>
                      )
                    )}
                  </fieldset>
                </Card>
              );
            })}
          </WorkflowGroup>
        ))}
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={draft.steps.length >= MAX_WORKFLOW_STEPS}
          onClick={() => {
            const step = blankStep();
            focusStep.current = { id: step.id };
            change({ ...draft, steps: [...draft.steps, step] });
          }}
        >
          {text.addStep}
        </Button>
        {draft.steps.length >= MAX_WORKFLOW_STEPS && (
          <Hint>{text.stepLimit(MAX_WORKFLOW_STEPS)}</Hint>
        )}
        <div className="button-row">
          <Button type="submit" disabled={saving || resourcesUnavailable}>
            {text.form.save}
          </Button>
          {initial && (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive"
              disabled={deleteDisabled}
              onClick={onDelete}
            >
              {text.form.delete}
            </Button>
          )}
        </div>
      </fieldset>
      <div role="status" aria-live="polite" aria-atomic="true">
        <Hint key={announcement.sequence}>{announcement.message}</Hint>
      </div>
      {error && <Hint error>{error}</Hint>}
      {saved && <Hint aria-live="polite">{text.saved}</Hint>}
    </form>
  );
}
