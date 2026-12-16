import { S } from "../strings.js";

export interface BackendDefinition {
  label: string;
  authMethod?: "cli";
  models: readonly { id: string; label: string }[];
}

export const BACKENDS = {
  claude: { label: S.backend.names.claude, authMethod: "cli", models: [
    { id: "claude-sonnet-4", label: S.backend.models.sonnet },
    { id: "claude-opus-4", label: S.backend.models.opus },
  ] },
  codex: { label: S.backend.names.codex, authMethod: "cli", models: [
    { id: "gpt-5-codex", label: S.backend.models.codex },
    { id: "gpt-5.1-codex", label: S.backend.models.codex51 },
  ] },
  gemini: { label: S.backend.names.gemini, authMethod: "cli", models: [
    { id: "gemini-2.5-pro", label: S.backend.models.geminiPro },
    { id: "gemini-2.5-flash", label: S.backend.models.geminiFlash },
  ] },
  gpt: { label: S.backend.names.gpt, models: [
    { id: "gpt-4.1", label: S.backend.models.gpt41 },
    { id: "gpt-4.1-mini", label: S.backend.models.gpt41mini },
  ] },
} as const satisfies Record<string, BackendDefinition>;

export function backendFor(id: BackendId, model: string): { id: BackendId; model: string; authMethod?: "cli" } {
  const backend: BackendDefinition = BACKENDS[id];
  return { id, model, ...(backend.authMethod ? { authMethod: backend.authMethod } : {}) };
}

export const SKILLS = ["review", "debug", "testing", "study", "summary"] as const;
export const MEMORY_CATEGORIES = ["decisions", "corrections", "preferences", "domain", "history"] as const;
export const HARNESS_BLOCKS = ["does", "always", "never", "communicates"] as const;
export const TEMPLATES = ["blank", "coding", "study"] as const;
export const AGENT_COLORS = ["blue", "green", "violet"] as const;

export type BackendId = keyof typeof BACKENDS;
export type CliBackendId = { [Id in BackendId]: typeof BACKENDS[Id] extends { authMethod: "cli" } ? Id : never }[BackendId];
export type SkillId = typeof SKILLS[number];
export type MemoryCategory = typeof MEMORY_CATEGORIES[number];
export type HarnessBlock = typeof HARNESS_BLOCKS[number];
export type TemplateId = typeof TEMPLATES[number];
export type AgentColor = typeof AGENT_COLORS[number];

export function modelLabel(backend: { id: BackendId; model: string }): string {
  return BACKENDS[backend.id].models.find((model) => model.id === backend.model)?.label ?? backend.model;
}
