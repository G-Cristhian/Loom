import { RuleEditor } from "../guardrails/rule-editor";
import { useEffect, useState, type ComponentType } from "react";
import type { CodexModels } from "../../../src/codex-models-fallback.js";
import { codexCli } from "../lib/codex-cli";
import { ToggleGroup } from "radix-ui";
import { DEFAULT_HELPER_CALLS, MAX_HELPER_CALLS, KNOWLEDGE_SEARCH_MODES, type KnowledgeSearchMode } from "../../../src/agents/agent.js";
import { S } from "../../../src/strings";
import { AGENT_COLORS, BACKENDS, backendFor, MEMORY_CATEGORIES, type BackendId, type CliBackendId } from "../../../src/agents/agent-data.js";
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
import { request } from "../lib/bridge-request";

const connections: Record<CliBackendId, ComponentType> = {
  claude: ClaudeConnection,
  codex: CodexConnection,
  gemini: GeminiConnection,
};

export const EDIT_SECTIONS = ["identity", "backend", "harness", "skills", "memory", "tools", "helpers", "guardrails"] as const;
export type EditSection = typeof EDIT_SECTIONS[number] | "knowledge";

export function AgentFormSection({ id, form }: { id: EditSection; form: AgentForm }) {
  const { draft, setDraft, hasApiKey, apiKey, setApiKey, raw, rawMode, setRawMode, rawError,
    nameError, directoryError, attachInput, patch, changeHarness, changeRaw } = form;
  const [codexModels, setCodexModels] = useState<CodexModels | null>(null);
  const [globalGuardrails, setGlobalGuardrails] = useState(false);
  useEffect(() => {
    if (id !== "guardrails") return;
    let active = true;
    void request(() => window.loom.settings.get()).then((settings) => {
      if (active) setGlobalGuardrails(!!settings.guardrails?.length);
    }).catch(() => {});
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    if (id !== "backend" || draft.backend.id !== "codex") return;
    let active = true;
    void codexCli.models().then((models) => { if (active) setCodexModels(models); }).catch(() => {});
    return () => { active = false; };
  }, [id, draft.backend.id]);
  const backend = BACKENDS[draft.backend.id];
  const cliId = draft.backend.id in connections ? draft.backend.id as CliBackendId : undefined;
  const Connection = cliId ? connections[cliId] : undefined;
  switch (id) {
    case "identity": return <>
      <Hint>{S.identity.hint}</Hint>
      <Field label={S.identity.name} error={nameError ? S.identity.nameError : null}>
        <Input ref={(input) => attachInput("name", input)} value={draft.identity.name} required placeholder={S.identity.namePlaceholder}
          onChange={(event) => patch("identity", { name: event.target.value })} />
      </Field>
      <Field label={S.identity.role}>
        <Input value={draft.identity.role} placeholder={S.identity.rolePlaceholder}
          onChange={(event) => patch("identity", { role: event.target.value })} />
      </Field>
      <ToggleGroup.Root type="single" value={draft.identity.color} aria-label={S.identity.color} className="segmented-switch self-start"
        onValueChange={(value) => { if (AGENT_COLORS.includes(value as typeof draft.identity.color)) patch("identity", { color: value as typeof draft.identity.color }); }}>
        {AGENT_COLORS.map((color) => <ToggleGroup.Item key={color} value={color} data-color={color}>
          {S.identity.colors[color]}
        </ToggleGroup.Item>)}
      </ToggleGroup.Root>
    </>;
    case "backend": return <>
      {cliId !== "gemini" && <Hint>{cliId ? S.backend[cliId].hint : S.backend.hint}</Hint>}
      <Field label={S.backend.picker}>
        <NativeSelect value={draft.backend.id} onChange={(event) => {
          const id = event.target.value as BackendId;
          patch("backend", backendFor(id, BACKENDS[id].models[0].id));
        }}>
          {Object.entries(BACKENDS).map(([id, backend]) => <option key={id} value={id}>{backend.label}</option>)}
        </NativeSelect>
      </Field>
      <Field label={S.backend.model} hint={draft.backend.id === "codex" ? codexModels ? draft.backend.model === "auto" ? S.backend.codex.modelDefault(codexModels.defaultModel) : undefined : S.backend.codex.modelLoading : undefined}>
        <NativeSelect value={draft.backend.model} onChange={(event) => patch("backend", { model: event.target.value })}>
          {draft.backend.id === "codex" ? <>
            <option value="auto">{S.backend.codex.automatic}</option>
            {codexModels?.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            {draft.backend.model !== "auto" && !codexModels?.models.some((model) => model.id === draft.backend.model) && <option value={draft.backend.model}>{codexModels ? S.backend.codex.modelUnavailable(draft.backend.model) : draft.backend.model}</option>}
          </> : backend.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </NativeSelect>
      </Field>
      {Connection ? <Connection /> : <Field label={S.backend.apiKey} hint={hasApiKey ? S.backend.savedApiKeyHint : S.backend.apiKeyHint}>
        <Input type="password" autoComplete="off" disabled={window.loom?.isWebBrowser} value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
      </Field>}
    </>;
    case "harness": return <HarnessEditor harness={draft.harness} onHarnessChange={changeHarness}
        raw={raw} rawMode={rawMode} onRawModeChange={setRawMode} error={rawError} onRawChange={changeRaw} />;
    case "skills": return <SkillsEditor skills={draft.skills} onChange={(skills) => setDraft((current) => ({ ...current, skills }))} />;
    case "memory": return <>
      <CheckRow label={S.memory.enabled} checked={draft.memory.enabled} onCheckedChange={(enabled) => patch("memory", { enabled })} />
      <Hint>{S.memory.privacy}</Hint>
      <Hint>{S.memory.hint}</Hint>
      <div className="toggle-list">
        {MEMORY_CATEGORIES.map((key) => <CheckRow key={key} label={S.memory.categories[key]} checked={draft.memory.categories[key]}
          onCheckedChange={(checked) => patch("memory", { categories: { ...draft.memory.categories, [key]: checked } })} />)}
      </div>
      <Field label={S.memory.seed} hint={S.memory.seedHint}>
        <Textarea rows={6} value={draft.memory.seed} placeholder={S.memory.seedPlaceholder}
          onChange={(event) => patch("memory", { seed: event.target.value })} />
      </Field>
    </>;
    case "knowledge": return <Field label={S.knowledgeBase.searchLabel} hint={S.knowledgeBase.searchHint}>
      <NativeSelect value={draft.knowledgeSearch} onChange={(event) => setDraft((current) => ({ ...current, knowledgeSearch: event.target.value as KnowledgeSearchMode }))}>
        {KNOWLEDGE_SEARCH_MODES.map((value) => <option key={value} value={value}>{S.knowledgeBase.searchOptions[value]}</option>)}
      </NativeSelect>
    </Field>;
    case "helpers": return <>
      <Hint>{S.helpers.hint}</Hint>
      {!("authMethod" in BACKENDS[draft.backend.id]) && <Hint>{S.helpers.unsupported}</Hint>}
      <div className="toggle-list">{form.availableHelpers.map((agent) => <CheckRow key={agent.id} label={agent.identity.name}
        checked={(draft.helpers?.agentIds ?? []).includes(agent.id)} onCheckedChange={(checked) => form.toggleHelper(agent.id, checked)} />)}</div>
      {!form.availableHelpers.length && <Hint>{S.helpers.empty}</Hint>}
      <Field label={S.helpers.maxCalls}><Input type="number" min={1} max={MAX_HELPER_CALLS} value={draft.helpers?.maxCalls ?? DEFAULT_HELPER_CALLS}
        onChange={(event) => form.setHelperMaxCalls(event.target.valueAsNumber)} /></Field>
    </>;
    case "guardrails": return <>
      {(globalGuardrails || !!draft.guardrails?.length) && (draft.backend.id === "codex" || draft.backend.id === "gemini") && <Hint>{S.guardrails.backendHints[draft.backend.id]}</Hint>}
      <RuleEditor rules={draft.guardrails ?? []} onChange={(guardrails) => setDraft((current) => ({ ...current, guardrails }))} />
    </>;
    case "tools": return <ToolsEditor isClaude={draft.backend.id === "claude"} isCodex={draft.backend.id === "codex"} tools={draft.tools} onChange={(tools) => patch("tools", tools)} directoryError={directoryError} directoryRef={(input) => attachInput("directory", input)} />;
  }
}
