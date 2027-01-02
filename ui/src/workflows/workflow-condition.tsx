import type { WorkflowCondition } from "../../../src/workflows/workflow.js";
import type { StorageError } from "../../../src/storage-result.js";
import { MAX_CONDITION_PATTERN } from "../../../src/workflows/workflow.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { CheckRow, Field, Hint, NativeSelect } from "../shared";

const text = S.workflows.condition;

export function ConditionLabel({
  condition,
  index,
  stepIds,
}: {
  condition: WorkflowCondition;
  index: number;
  stepIds: string[];
}) {
  function target(id?: string) {
    if (id === undefined) return text.routeThis;
    if (id === "end") return text.routeEnd;
    if (id === stepIds[index]) return text.routeThis;
    const to = stepIds.indexOf(id);
    return to < 0 ? text.errors.target.replace(/\.$/, "") : text.routeStep(to + 1);
  }
  return (
    <Hint>
      {text.label(
        condition.pattern,
        condition.mode === "regex",
        target(condition.onMatch),
        target(condition.onNoMatch),
      )}
    </Hint>
  );
}

export function ConditionEditor({
  condition,
  index,
  stepIds,
  routeStarts = stepIds,
  error,
  onChange,
  onRemove,
}: {
  condition: WorkflowCondition;
  index: number;
  stepIds: string[];
  routeStarts?: string[];
  error?: StorageError;
  onChange: (condition: WorkflowCondition) => void;
  onRemove: () => void;
}) {
  const field = `steps.${index}.condition`;
  const startsParallelGroup =
    index + 1 < stepIds.length && !routeStarts.includes(stepIds[index + 1]);
  function routeSelect(key: "onMatch" | "onNoMatch") {
    const value = condition[key] ?? "";
    const targetIndex = stepIds.indexOf(value);
    return (
      <Field
        label={text[key](index + 1)}
        error={error?.field === `${field}.${key}` ? error.message : undefined}
      >
        <NativeSelect
          value={value}
          onChange={(event) => {
            const next = { ...condition };
            if (key === "onNoMatch" && !event.target.value) delete next.onNoMatch;
            else next[key] = event.target.value;
            onChange(next);
          }}
        >
          {key === "onNoMatch" && <option value="">{text.continue}</option>}
          {value && value !== "end" && (targetIndex < index || !routeStarts.includes(value)) && (
            <option value={value} disabled>
              {targetIndex < 0 ? text.errors.target : S.workflows.step(targetIndex + 1)}
            </option>
          )}
          {(value === stepIds[index] || startsParallelGroup) &&
            stepIds[index] !== "end" &&
            routeStarts.includes(stepIds[index]) && (
              <option value={stepIds[index]}>{text.thisStep}</option>
            )}
          {stepIds
            .slice(index + 1)
            .filter((id) => id !== "end" && routeStarts.includes(id))
            .map((id) => (
              <option key={id} value={id}>
                {S.workflows.step(stepIds.indexOf(id) + 1)}
              </option>
            ))}
          <option value="end">{text.end}</option>
        </NativeSelect>
      </Field>
    );
  }
  return (
    <fieldset className="form">
      <legend className="mb-3 font-semibold">{text.title}</legend>
      <Hint>{text.hint}</Hint>
      {routeStarts.length < stepIds.length && <Hint>{S.workflows.parallel.targetHint}</Hint>}
      <Field
        label={text.mode(index + 1)}
        error={error?.field === field ? error.message : undefined}
      >
        <NativeSelect
          value={condition.mode}
          onChange={(event) =>
            onChange({ ...condition, mode: event.target.value as WorkflowCondition["mode"] })
          }
        >
          <option value="text">{text.text}</option>
          <option value="regex">{text.regex}</option>
        </NativeSelect>
      </Field>
      <Field
        label={text.pattern(index + 1)}
        error={error?.field === `${field}.pattern` ? error.message : undefined}
      >
        <Input
          data-condition-pattern
          required
          maxLength={MAX_CONDITION_PATTERN}
          value={condition.pattern}
          onChange={(event) => onChange({ ...condition, pattern: event.target.value })}
        />
      </Field>
      <CheckRow
        label={text.ignoreCase(index + 1)}
        checked={condition.ignoreCase}
        onCheckedChange={(ignoreCase) => onChange({ ...condition, ignoreCase })}
      />
      {routeSelect("onMatch")}
      {routeSelect("onNoMatch")}
      <Button type="button" variant="ghost" className="self-start" onClick={onRemove}>
        {text.remove}
      </Button>
    </fieldset>
  );
}
