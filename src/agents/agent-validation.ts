import { validGuardrailRules } from "../guardrails/guardrails.js";
import { versionEqual as sameShape } from "./agent-versions.js";
export { versionEqual as sameShape } from "./agent-versions.js";
import { hasControlCharacters, nameSlug, validSlugId } from "../text-validation.js";
import { isAbsolute } from "node:path";
import { recoverCustomTools } from "../tools/custom-tool.js";
import { AGENT_COVERS } from "./agent-covers.js";
import {
  AGENT_COLORS,
  AGENT_ICONS,
  BACKENDS,
  backendFor,
  migrateModel,
  SKILLS,
  type BackendId,
} from "./agent-data.js";
import {
  DEFAULT_KNOWLEDGE_SEARCH,
  KNOWLEDGE_SEARCH_MODES,
  MAX_HELPER_CALLS,
  agentDraft,
  createAgentDraft,
  type Agent,
  type AgentInput,
} from "./agent.js";

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function choice<T extends string>(value: unknown, values: readonly T[], fallback: T): T {
  return values.includes(value as T) ? (value as T) : fallback;
}
function fields<T extends Record<string, string | boolean>>(value: unknown, defaults: T): T {
  const saved = record(value);
  const result = { ...defaults };
  for (const key in defaults) {
    if (typeof saved[key] === typeof defaults[key]) result[key] = saved[key] as T[typeof key];
  }
  return result;
}

function validHelpers(value: unknown): value is NonNullable<Agent["helpers"]> {
  const h = record(value);
  return (
    Array.isArray(h.agentIds) &&
    h.agentIds.length <= 200 &&
    h.agentIds.every(validSlugId) &&
    new Set(h.agentIds).size === h.agentIds.length &&
    Number.isInteger(h.maxCalls) &&
    (h.maxCalls as number) >= 1 &&
    (h.maxCalls as number) <= MAX_HELPER_CALLS &&
    Object.keys(h).every((key) => key === "agentIds" || key === "maxCalls")
  );
}

export function recoverAgent(value: unknown): Agent | null {
  const saved = record(value);
  const identity = record(saved.identity);
  if (
    typeof saved.id !== "string" ||
    !saved.id.trim() ||
    typeof identity.name !== "string" ||
    !identity.name.trim()
  )
    return null;
  const draft = createAgentDraft();
  const backend = record(saved.backend);
  const backendId = choice(backend.id, Object.keys(BACKENDS) as BackendId[], draft.backend.id);
  const models = BACKENDS[backendId].models;
  const modelId = migrateModel(backendId, backend.model);
  const memory = record(saved.memory);
  const tools = record(saved.tools);
  const github = record(tools.github);
  const terminal = record(tools.terminal);
  return {
    ...draft,
    knowledgeSearch: choice(
      saved.knowledgeSearch,
      KNOWLEDGE_SEARCH_MODES,
      DEFAULT_KNOWLEDGE_SEARCH,
    ),
    ...(validHelpers(saved.helpers) ? { helpers: saved.helpers } : {}),
    ...(validGuardrailRules(saved.guardrails) ? { guardrails: saved.guardrails } : {}),
    ...(saved.imported === true ? { imported: true as const } : {}),
    id: saved.id,
    hasApiKey: saved.hasApiKey === true,
    createdAt:
      typeof saved.createdAt === "string" && Number.isFinite(Date.parse(saved.createdAt))
        ? saved.createdAt
        : new Date(0).toISOString(),
    identity: {
      ...fields(identity, draft.identity),
      color: choice(identity.color, AGENT_COLORS, draft.identity.color),
      icon: choice(identity.icon, AGENT_ICONS, draft.identity.icon),
      cover: choice(identity.cover, AGENT_COVERS, draft.identity.cover),
    },
    backend: {
      ...backendFor(
        backendId,
        backendId === "codex" && typeof modelId === "string" && modelId.trim()
          ? modelId
          : (models.find((model) => model.id === modelId)?.id ?? models[0].id),
      ),
      ...(backendId === "codex" && typeof backend.modelNotice === "string"
        ? { modelNotice: backend.modelNotice }
        : {}),
    },
    harness: fields(saved.harness, draft.harness),
    skills: Array.isArray(saved.skills)
      ? [
          ...new Set(
            saved.skills.filter((id): id is Agent["skills"][number] => SKILLS.includes(id)),
          ),
        ]
      : draft.skills,
    memory: {
      ...fields(memory, { enabled: false, seed: draft.memory.seed }),
      categories: fields(memory.categories, draft.memory.categories),
    },
    tools: {
      custom: recoverCustomTools(tools.custom, isAbsolute),
      github: {
        ...fields(github, draft.tools.github),
        permission: choice(github.permission, ["read", "write"], draft.tools.github.permission),
      },
      canvas: fields(tools.canvas, draft.tools.canvas),
      files: fields(tools.files, draft.tools.files),
      web: fields(tools.web, draft.tools.web),
      terminal: {
        ...fields(terminal, draft.tools.terminal),
        permission:
          terminal.enabled === false
            ? "none"
            : choice(terminal.permission, ["none", "allowed", "full"], "none"),
      },
    },
  };
}

export function agentSlug(name: string): string {
  return nameSlug(name, "agent");
}

export function validAgentInput(value: unknown): value is AgentInput {
  const saved = record(value);
  const updating = Object.hasOwn(saved, "id");
  if (updating && !validSlugId(saved.id)) return false;
  if (
    saved.helpers !== undefined &&
    (!validHelpers(saved.helpers) ||
      (updating && saved.helpers.agentIds.includes(saved.id as string)))
  )
    return false;
  const recovered = recoverAgent(
    updating
      ? saved
      : {
          ...saved,
          id: "agent",
          createdAt: new Date(0).toISOString(),
          hasApiKey: false,
        },
  );
  if (!recovered || (recovered.tools.files.enabled && !recovered.tools.files.directory.trim()))
    return false;
  const normalized = {
    ...saved,
    knowledgeSearch: saved.knowledgeSearch ?? DEFAULT_KNOWLEDGE_SEARCH,
  };
  return sameShape(normalized, updating ? recovered : agentDraft(recovered));
}

export function validApiKey(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && !hasControlCharacters(value));
}
