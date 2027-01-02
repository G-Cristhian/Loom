import { RuleEditor } from "../guardrails/rule-editor";
import { useEffect, useId, useState, type ComponentType } from "react";
import type { CodexModels } from "../../../src/codex-models-fallback.js";
import { codexCli } from "../lib/codex-cli";
import {
  DEFAULT_HELPER_CALLS,
  MAX_HELPER_CALLS,
  KNOWLEDGE_SEARCH_MODES,
  type KnowledgeSearchMode,
} from "../../../src/agents/agent.js";
import { S } from "../../../src/strings";
import {
  BACKENDS,
  backendFor,
  MEMORY_CATEGORIES,
  type BackendId,
  type CliBackendId,
} from "../../../src/agents/agent-data.js";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { CheckRow, Field, Hint, NativeSelect } from "../shared";
import { HarnessEditor } from "./harness-editor";
import { SkillsEditor } from "./skills-editor";
import { ToolsEditor } from "./tools-editor";
import type { AgentForm } from "./use-agent-form";
import { ClaudeConnection } from "./claude-connection";
import { CodexConnection } from "./codex-connection";
import { GeminiConnection } from "./gemini-connection";

const connections: Record<CliBackendId, ComponentType> = {
  claude: ClaudeConnection,
  codex: CodexConnection,
  gemini: GeminiConnection,
};

export const EDIT_SECTIONS = [
  "identity",
  "harness",
  "memory",
  "skills",
  "tools",
  "helpers",
  "guardrails",
] as const;
export type EditSection = (typeof EDIT_SECTIONS)[number] | "knowledge";

const BACKEND_IDS = Object.keys(BACKENDS) as BackendId[];
const MAX_ROLE_SUGGESTION = 40;

export function AgentFormSection({
  id,
  form,
  roles = [],
}: {
  id: EditSection;
  form: AgentForm;
  roles?: string[];
}) {
  const {
    draft,
    setDraft,
    hasApiKey,
    apiKey,
    setApiKey,
    raw,
    rawMode,
    setRawMode,
    rawError,
    nameError,
    directoryError,
    attachInput,
    patch,
    changeHarness,
    changeRaw,
  } = form;
  const rolesId = useId();
  const roleOptions = [
    ...new Set([
      ...S.identity.roleSuggestions,
      ...roles.filter((role) => role && role.length <= MAX_ROLE_SUGGESTION),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  const [codexModels, setCodexModels] = useState<CodexModels | null>(null);
  useEffect(() => {
    if (id !== "identity" || draft.backend.id !== "codex") return;
    let active = true;
    void codexCli
      .models()
      .then((models) => {
        if (active) setCodexModels(models);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id, draft.backend.id]);
  const backend = BACKENDS[draft.backend.id];
  const codexOptions: { id: string; label: string }[] = [
    { id: "auto", label: S.backend.codex.automatic },
    ...(codexModels?.models ?? []),
  ];
  if (
    draft.backend.id === "codex" &&
    !codexOptions.some((model) => model.id === draft.backend.model)
  ) {
    codexOptions.push({
      id: draft.backend.model,
      label: codexModels
        ? S.backend.codex.modelUnavailable(draft.backend.model)
        : draft.backend.model,
    });
  }
  const cliId = draft.backend.id in connections ? (draft.backend.id as CliBackendId) : undefined;
  const Connection = cliId ? connections[cliId] : undefined;
  switch (id) {
    case "identity":
      return (
        <>
          <div className="field-pair">
            <Field label={S.identity.name} error={nameError ? S.identity.nameError : null}>
              <Input
                ref={(input) => attachInput("name", input)}
                value={draft.identity.name}
                required
                placeholder={S.identity.namePlaceholder}
                onChange={(event) => patch("identity", { name: event.target.value })}
              />
            </Field>
            <Field label={S.identity.role}>
              <Input
                list={rolesId}
                value={draft.identity.role}
                placeholder={S.identity.rolePlaceholder}
                onChange={(event) => patch("identity", { role: event.target.value })}
              />
            </Field>
            <datalist id={rolesId}>
              {roleOptions.map((role) => (
                <option key={role} value={role} />
              ))}
            </datalist>
          </div>
          <Field label={S.identity.description}>
            <Input
              value={draft.identity.description}
              placeholder={S.identity.descriptionPlaceholder}
              onChange={(event) => patch("identity", { description: event.target.value })}
            />
          </Field>
          <Field
            label={S.backend.model}
            hint={
              draft.backend.id === "codex"
                ? codexModels
                  ? draft.backend.model === "auto"
                    ? S.backend.codex.modelDefault(codexModels.defaultModel)
                    : undefined
                  : S.backend.codex.modelLoading
                : undefined
            }
          >
            <NativeSelect
              value={draft.backend.model}
              onChange={(event) => {
                const { value: model, selectedOptions } = event.target;
                const next = selectedOptions[0].dataset.backend as BackendId;
                patch("backend", next === draft.backend.id ? { model } : backendFor(next, model));
              }}
            >
              {BACKEND_IDS.map((item) => (
                <optgroup key={item} label={BACKENDS[item].label}>
                  {(item === "codex" ? codexOptions : BACKENDS[item].models).map((model) => (
                    <option key={model.id} value={model.id} data-backend={item}>
                      {model.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
          </Field>
          {cliId !== "gemini" && <Hint>{cliId ? S.backend[cliId].hint : S.backend.hint}</Hint>}
          {Connection ? (
            <Connection />
          ) : (
            <Field
              label={S.backend.apiKey}
              hint={hasApiKey ? S.backend.savedApiKeyHint : S.backend.apiKeyHint}
            >
              <Input
                type="password"
                autoComplete="off"
                disabled={window.loom?.isWebBrowser}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </Field>
          )}
        </>
      );
    case "harness":
      return (
        <HarnessEditor
          harness={draft.harness}
          onHarnessChange={changeHarness}
          raw={raw}
          rawMode={rawMode}
          onRawModeChange={setRawMode}
          error={rawError}
          onRawChange={changeRaw}
        />
      );
    case "skills":
      return (
        <SkillsEditor
          skills={draft.skills}
          onChange={(skills) => setDraft((current) => ({ ...current, skills }))}
        />
      );
    case "memory":
      return (
        <>
          <CheckRow
            label={S.memory.enabled}
            checked={draft.memory.enabled}
            onCheckedChange={(enabled) => patch("memory", { enabled })}
          />
          <Hint>{S.memory.privacy}</Hint>
          <Hint>{S.memory.hint}</Hint>
          <div className="toggle-list">
            {MEMORY_CATEGORIES.map((key) => (
              <CheckRow
                key={key}
                label={S.memory.categories[key]}
                checked={draft.memory.categories[key]}
                onCheckedChange={(checked) =>
                  patch("memory", { categories: { ...draft.memory.categories, [key]: checked } })
                }
              />
            ))}
          </div>
          <Field label={S.memory.seed} hint={S.memory.seedHint}>
            <Textarea
              rows={6}
              value={draft.memory.seed}
              placeholder={S.memory.seedPlaceholder}
              onChange={(event) => patch("memory", { seed: event.target.value })}
            />
          </Field>
        </>
      );
    case "knowledge":
      return (
        <Field label={S.knowledgeBase.searchLabel} hint={S.knowledgeBase.searchHint}>
          <NativeSelect
            value={draft.knowledgeSearch}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                knowledgeSearch: event.target.value as KnowledgeSearchMode,
              }))
            }
          >
            {KNOWLEDGE_SEARCH_MODES.map((value) => (
              <option key={value} value={value}>
                {S.knowledgeBase.searchOptions[value]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      );
    case "helpers":
      return (
        <>
          <Hint>{S.helpers.hint}</Hint>
          {!("authMethod" in BACKENDS[draft.backend.id]) && <Hint>{S.helpers.unsupported}</Hint>}
          <div className="toggle-list">
            {form.availableHelpers.map((agent) => (
              <CheckRow
                key={agent.id}
                label={agent.identity.name}
                checked={(draft.helpers?.agentIds ?? []).includes(agent.id)}
                onCheckedChange={(checked) => form.toggleHelper(agent.id, checked)}
              />
            ))}
          </div>
          {!form.availableHelpers.length && <Hint>{S.helpers.empty}</Hint>}
          <Field label={S.helpers.maxCalls}>
            <Input
              type="number"
              min={1}
              max={MAX_HELPER_CALLS}
              value={draft.helpers?.maxCalls ?? DEFAULT_HELPER_CALLS}
              onChange={(event) => form.setHelperMaxCalls(event.target.valueAsNumber)}
            />
          </Field>
        </>
      );
    case "guardrails":
      return (
        <>
          {(draft.backend.id === "codex" || draft.backend.id === "gemini") && (
            <Hint>{S.guardrails.backendHint(backend.label)}</Hint>
          )}
          <RuleEditor
            rules={draft.guardrails ?? []}
            onChange={(guardrails) => setDraft((current) => ({ ...current, guardrails }))}
          />
        </>
      );
    case "tools":
      return (
        <ToolsEditor
          isClaude={draft.backend.id === "claude"}
          isCodex={draft.backend.id === "codex"}
          tools={draft.tools}
          onChange={(tools) => patch("tools", tools)}
          directoryError={directoryError}
          directoryRef={(input) => attachInput("directory", input)}
        />
      );
  }
}
