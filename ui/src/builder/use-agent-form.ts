import { useEffect, useMemo, useRef, useState } from "react";
import { S } from "../../../src/strings";
import {
  DEFAULT_HELPER_CALLS,
  MAX_HELPER_CALLS,
  agentDraft,
  createAgentDraft,
  type Agent,
  type AgentDraft,
  type Harness,
} from "../../../src/agents/agent.js";
import { configToHarness, harnessToConfig } from "../../../src/agents/harness-config.js";
import type { EditSection } from "./agent-form-section";
import { validGuardrailRules } from "../../../src/guardrails/guardrails.js";
import type { SavedAgent } from "../../../src/agents/agent.js";
import { StorageError } from "../../../src/storage-result.js";

export interface AgentFormProps {
  availableAgents?: SavedAgent[];
  onSave: (agent: AgentDraft, apiKey?: string) => Promise<void>;
  onExit: () => void;
  onDirtyChange: (dirty: boolean) => void;
  roles?: string[];
}

interface UseAgentFormProps extends AgentFormProps {
  initial?: Agent;
  preset?: AgentDraft;
  onInvalid: (section: EditSection) => void;
}

export function useAgentForm({
  initial,
  preset,
  availableAgents = [],
  onSave,
  onExit,
  onDirtyChange,
  onInvalid,
}: UseAgentFormProps) {
  const [initialDraft] = useState(() =>
    initial ? agentDraft(initial) : (preset ?? createAgentDraft()),
  );
  const [draft, setDraft] = useState(initialDraft);
  const availableHelpers = useMemo(
    () => availableAgents.filter((agent) => agent.id !== initial?.id),
    [availableAgents, initial?.id],
  );
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const initialRaw = useMemo(() => harnessToConfig(initialDraft.harness), [initialDraft]);
  const initialJson = useMemo(() => JSON.stringify(initialDraft), [initialDraft]);
  const [rawOverride, setRawOverride] = useState<string | null>(null);
  const [rawMode, setRawMode] = useState(false);
  const raw = useMemo(
    () => (rawMode ? (rawOverride ?? harnessToConfig(draft.harness)) : ""),
    [rawMode, rawOverride, draft.harness],
  );
  const [rawError, setRawError] = useState<string | null>(null);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const nameError = saveAttempted && !draft.identity.name.trim();
  const directoryError =
    saveAttempted && draft.tools.files.enabled && !draft.tools.files.directory.trim();
  const [saveError, setSaveError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const focusTarget = useRef<"name" | "directory" | null>("name");

  function attachInput(target: "name" | "directory", input: HTMLInputElement | null) {
    const ref = target === "name" ? nameInput : directoryInput;
    ref.current = input;
    if (input && focusTarget.current === target) {
      input.focus();
      focusTarget.current = null;
    }
  }
  function focusField(target: "name" | "directory") {
    focusTarget.current = target;
    attachInput(target, target === "name" ? nameInput.current : directoryInput.current);
  }

  const draftDirty = useMemo(() => JSON.stringify(draft) !== initialJson, [draft, initialJson]);
  const dirty =
    draftDirty || apiKey.length > 0 || (rawOverride !== null && rawOverride !== initialRaw);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {
    setApiKey("");
  }, [draft.backend.id]);

  function patch<K extends Exclude<keyof AgentDraft, "skills" | "knowledgeSearch">>(
    section: K,
    partial: Partial<AgentDraft[K]>,
  ) {
    setDraft((current) => ({
      ...current,
      [section]:
        section === "backend" && "id" in partial ? partial : { ...current[section], ...partial },
    }));
  }
  function toggleHelper(id: string, checked: boolean) {
    setDraft((current) => {
      const helpers = current.helpers ?? { agentIds: [], maxCalls: DEFAULT_HELPER_CALLS };
      return {
        ...current,
        helpers: {
          ...helpers,
          agentIds: checked
            ? [...helpers.agentIds, id]
            : helpers.agentIds.filter((item) => item !== id),
        },
      };
    });
  }
  function setHelperMaxCalls(value: number) {
    if (Number.isInteger(value) && value >= 1 && value <= MAX_HELPER_CALLS)
      setDraft((current) => ({
        ...current,
        helpers: { agentIds: current.helpers?.agentIds ?? [], maxCalls: value },
      }));
  }
  function changeHarness(harness: Harness) {
    patch("harness", harness);
    setRawOverride(null);
    setRawError(null);
  }
  function changeRaw(value: string) {
    setRawOverride(value);
    const result = configToHarness(value);
    setRawError(result.ok ? null : result.error);
    if (result.ok) patch("harness", result.harness);
  }
  async function save() {
    if (saving) return;
    setSaveAttempted(true);
    setSaveError(null);
    if (!draft.identity.name.trim()) {
      onInvalid("identity");
      focusField("name");
      return;
    }
    if (rawError) {
      onInvalid("harness");
      setRawMode(true);
      return;
    }
    if (draft.tools.files.enabled && !draft.tools.files.directory.trim()) {
      onInvalid("tools");
      focusField("directory");
      return;
    }
    if (!validGuardrailRules(draft.guardrails ?? [])) {
      onInvalid("guardrails");
      setSaveError(S.guardrails.saveError);
      return;
    }
    setSaving(true);
    try {
      await onSave(
        {
          ...draft,
          identity: {
            ...draft.identity,
            name: draft.identity.name.trim(),
            role: draft.identity.role.trim(),
            description: draft.identity.description.trim(),
          },
        },
        apiKey || undefined,
      );
      setApiKey("");
      onExit();
    } catch (error) {
      if (error instanceof StorageError && error.code === "desktopOnly")
        setSaveError(error.message);
      else if (error instanceof StorageError && error.code === "storage")
        setSaveError(S.builder.saveError);
      else if (error instanceof StorageError && error.code === "keychain")
        setSaveError(S.builder.keychainError);
      else {
        setSaveError(S.common.error);
        console.error(error);
      }
    } finally {
      setSaving(false);
    }
  }

  return {
    draft,
    setDraft,
    availableHelpers,
    apiKey,
    setApiKey,
    saving,
    dirty,
    hasApiKey: initial?.hasApiKey ?? false,
    raw,
    rawMode,
    setRawMode,
    rawError,
    nameError,
    directoryError,
    saveError,
    attachInput,
    patch,
    toggleHelper,
    setHelperMaxCalls,
    changeHarness,
    changeRaw,
    save,
  };
}

export type AgentForm = ReturnType<typeof useAgentForm>;
