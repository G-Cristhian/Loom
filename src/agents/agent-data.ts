import { S } from "../strings.js";

interface BackendDefinition {
  label: string;
  authMethod?: "cli";
  models: readonly { id: string; label: string }[];
}

export const BACKENDS = {
  claude: {
    label: S.backend.names.claude,
    authMethod: "cli",
    models: [
      { id: "claude-sonnet-5-5", label: S.backend.models.sonnet55 },
      { id: "claude-opus-5-5", label: S.backend.models.opus55 },
    ],
  },
  codex: {
    label: S.backend.names.codex,
    authMethod: "cli",
    models: [
      { id: "auto", label: S.backend.codex.automatic },
      { id: "gpt-6-astra", label: S.backend.models.astra6 },
    ],
  },
  gemini: {
    label: S.backend.names.gemini,
    authMethod: "cli",
    models: [
      { id: "gemini-3.8-flash", label: S.backend.models.gemini38Flash },
      { id: "gemini-3.5-flash-lite", label: S.backend.models.gemini35FlashLite },
    ],
  },
  gpt: {
    label: S.backend.names.gpt,
    models: [
      { id: "gpt-4.1", label: S.backend.models.gpt41 },
      { id: "gpt-4.1-mini", label: S.backend.models.gpt41mini },
    ],
  },
} as const satisfies Record<string, BackendDefinition>;

export function supportsImages(backend: BackendId, _model: string): boolean {
  return backend === "claude" || backend === "gemini";
}

const RETIRED_MODELS: Readonly<
  Record<string, (typeof BACKENDS)[BackendId]["models"][number]["id"]>
> = {
  "claude-sonnet-4": "claude-sonnet-5-5",
  "claude-opus-4": "claude-opus-5-5",
  "gpt-6.2-sol": "gpt-6-astra",
  "gpt-6.3-astra": "gpt-6-astra",
  "gpt-5-codex": "gpt-6-astra",
  "gpt-5.1-codex": "gpt-6-astra",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
};

export function migrateModel(backend: BackendId, model: unknown): unknown {
  if (typeof model !== "string") return model;
  if (backend === "codex" && /^gpt-5.*-codex(?:-.+)?$/.test(model)) return "gpt-6-astra";
  const migrated = Object.hasOwn(RETIRED_MODELS, model) ? RETIRED_MODELS[model] : model;
  return backend === "codex" && !BACKENDS.codex.models.some((item) => item.id === migrated)
    ? model
    : migrated;
}

export function backendFor(
  id: BackendId,
  model: string,
): { id: BackendId; model: string; authMethod?: "cli" } {
  const backend: BackendDefinition = BACKENDS[id];
  return { id, model, ...(backend.authMethod ? { authMethod: backend.authMethod } : {}) };
}

export const SKILLS = ["review", "debug", "testing", "study", "summary"] as const;
export const MEMORY_CATEGORIES = [
  "decisions",
  "corrections",
  "preferences",
  "domain",
  "history",
] as const;
export const HARNESS_BLOCKS = ["does", "always", "never", "communicates"] as const;
export const TEMPLATES = ["blank", "coding", "study"] as const;
export const AGENT_COLORS = ["blue", "green", "violet", "orange", "teal", "burgundy"] as const;
export const AGENT_ICONS = [
  "bot",
  "chart",
  "code",
  "feather",
  "telescope",
  "database",
  "flask",
  "book",
  "message",
  "file",
] as const;

export type BackendId = keyof typeof BACKENDS;
export type CliBackendId = {
  [Id in BackendId]: (typeof BACKENDS)[Id] extends { authMethod: "cli" } ? Id : never;
}[BackendId];
export type SkillId = (typeof SKILLS)[number];
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export type HarnessBlock = (typeof HARNESS_BLOCKS)[number];
export type TemplateId = (typeof TEMPLATES)[number];
export type AgentColor = (typeof AGENT_COLORS)[number];
export type AgentIcon = (typeof AGENT_ICONS)[number];

export function modelLabel(backend: { id: BackendId; model: string }): string {
  return (
    BACKENDS[backend.id].models.find((model) => model.id === backend.model)?.label ?? backend.model
  );
}
