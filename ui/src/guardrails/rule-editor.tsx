import { S } from "../../../src/strings";
import {
  validateRegex,
  type GuardrailRule,
  type GuardrailType,
  type GuardrailAction,
} from "../../../src/guardrails/guardrails";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { CheckRow, Field, Hint, NativeSelect } from "../shared";

const t = S.guardrails;
export function RuleEditor({
  rules,
  onChange,
}: {
  rules: GuardrailRule[];
  onChange: (rules: GuardrailRule[]) => void;
}) {
  function update(id: string, change: Partial<GuardrailRule>) {
    onChange(rules.map((rule) => (rule.id === id ? { ...rule, ...change } : rule)));
  }
  return (
    <div className="form">
      <Hint>{t.editorHint}</Hint>
      <Hint>{t.flagHint}</Hint>
      <Hint>{t.holdHint}</Hint>
      {rules.map((rule) => (
        <section
          key={rule.id}
          className="form rounded-lg border border-border p-4"
          aria-label={rule.name || t.name}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CheckRow
              label={t.enabled}
              checked={rule.enabled}
              onCheckedChange={(enabled) => update(rule.id, { enabled })}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onChange(rules.filter((item) => item.id !== rule.id))}
            >
              {t.delete}
            </Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t.name} error={!rule.name.trim() ? t.nameRequired : null}>
              <Input
                value={rule.name}
                maxLength={200}
                onChange={(e) => update(rule.id, { name: e.target.value })}
              />
            </Field>
            <Field label={t.type}>
              <NativeSelect
                value={rule.type}
                onChange={(e) => update(rule.id, { type: e.target.value as GuardrailType })}
              >
                {Object.entries(t.types).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {(rule.type === "phrase" || rule.type === "regex") && (
              <Field
                label={t.pattern}
                error={
                  rule.type === "regex"
                    ? validateRegex(rule.pattern ?? "")
                    : !rule.pattern?.trim()
                      ? t.phraseRequired
                      : null
                }
              >
                <Input
                  value={rule.pattern ?? ""}
                  maxLength={128}
                  onChange={(e) => update(rule.id, { pattern: e.target.value })}
                />
              </Field>
            )}
            <Field label={t.action}>
              <NativeSelect
                value={rule.action}
                onChange={(e) => update(rule.id, { action: e.target.value as GuardrailAction })}
              >
                {Object.entries(t.actions).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </div>
          <Hint>{rule.action === "flag" ? t.flagHint : t.holdHint}</Hint>
        </section>
      ))}
      <Button
        type="button"
        variant="outline"
        className="self-start"
        disabled={rules.length >= 100}
        onClick={() =>
          onChange([
            ...rules,
            {
              id: crypto.randomUUID(),
              name: "",
              type: "phrase",
              pattern: "",
              action: "flag",
              enabled: true,
            },
          ])
        }
      >
        {t.add}
      </Button>
    </div>
  );
}
