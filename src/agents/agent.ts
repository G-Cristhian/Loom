export const MAX_HELPER_CALLS = 20;
export const DEFAULT_HELPER_CALLS = 5;

import { S } from "../strings.js";
import type { GuardrailRule } from "../guardrails/guardrails.js";
import type { CustomTool } from "../tools/custom-tool.js";
import type { KnowledgeBase } from "./knowledge-base.js";
export type { CustomTool } from "../tools/custom-tool.js";
import type { AgentCover } from "./agent-covers.js";
import {
  BACKENDS,
  backendFor,
  type AgentColor,
  type AgentIcon,
  type BackendId,
  type HarnessBlock,
  type MemoryCategory,
  type SkillId,
} from "./agent-data.js";

export const KNOWLEDGE_SEARCH_MODES = ["every", "first", "off"] as const;
export type KnowledgeSearchMode = (typeof KNOWLEDGE_SEARCH_MODES)[number];
export const DEFAULT_KNOWLEDGE_SEARCH: KnowledgeSearchMode = "every";

export type Harness = Record<HarnessBlock, string>;

export interface Agent {
  knowledgeSearch?: KnowledgeSearchMode;
  guardrails?: GuardrailRule[];
  helpers?: { agentIds: string[]; maxCalls: number };
  imported?: true;
  id: string;
  identity: {
    name: string;
    role: string;
    description: string;
    color: AgentColor;
    icon: AgentIcon;
    cover: AgentCover;
  };
  backend: { id: BackendId; model: string; authMethod?: "cli"; modelNotice?: string };
  harness: Harness;
  skills: SkillId[];
  memory: { enabled: boolean; categories: Record<MemoryCategory, boolean>; seed: string };
  tools: {
    custom: CustomTool[];
    github: { enabled: boolean; permission: "read" | "write" };
    canvas: { enabled: boolean };
    files: { enabled: boolean; directory: string };
    web: { enabled: boolean };
    terminal: { permission: "allowed" | "full" | "none"; allowedCommands: string };
  };
  createdAt: string;
  hasApiKey: boolean;
}

export type AgentDraft = Omit<Agent, "id" | "createdAt" | "hasApiKey" | "imported">;

export type AgentInput = AgentDraft | Agent;

export interface SavedAgent extends Agent {
  codexSavedModel?: string;
  contextFiles: string[];
  knowledgeBase?: KnowledgeBase;
  readonly updatedAt: string;
  readonly folder: string;
}

export function agentDraft(agent: AgentDraft): AgentDraft {
  const { identity, backend, harness, skills, memory, tools } = agent;
  return {
    identity,
    backend,
    harness,
    skills,
    memory,
    tools,
    knowledgeSearch: agent.knowledgeSearch ?? DEFAULT_KNOWLEDGE_SEARCH,
    ...(agent.guardrails === undefined ? {} : { guardrails: agent.guardrails }),
    ...(agent.helpers === undefined ? {} : { helpers: agent.helpers }),
  };
}

export function createAgentDraft(): AgentDraft {
  return {
    knowledgeSearch: DEFAULT_KNOWLEDGE_SEARCH,
    identity: { name: "", role: "", description: "", color: "blue", icon: "bot", cover: "" },
    backend: backendFor("claude", BACKENDS.claude.models[0].id),
    harness: { ...S.harness.templateText.blank },
    skills: [],
    memory: {
      enabled: false,
      categories: {
        decisions: false,
        corrections: false,
        preferences: false,
        domain: false,
        history: false,
      },
      seed: "",
    },
    tools: {
      custom: [],
      github: { enabled: false, permission: "read" },
      canvas: { enabled: false },
      files: { enabled: false, directory: "" },
      web: { enabled: false },
      terminal: { permission: "allowed", allowedCommands: "" },
    },
  };
}
