import { S } from "../strings.js";
import {
  BACKENDS,
  backendFor,
  type AgentColor,
  type AgentIcon,
  type CliBackendId,
} from "./agent-data.js";
import type { AgentCover } from "./agent-covers.js";
import { createAgentDraft, type AgentDraft } from "./agent.js";

export type AgentTemplateId = keyof typeof S.agentTemplates;

export const AGENT_TEMPLATES = Object.freeze(
  (
    [
      {
        id: "research",
        provider: "claude",
        color: "blue",
        icon: "telescope",
        cover: "",
        ...S.agentTemplates.research,
      },
      {
        id: "codeReview",
        provider: "codex",
        color: "green",
        icon: "code",
        cover: "",
        ...S.agentTemplates.codeReview,
      },
      {
        id: "email",
        provider: "claude",
        color: "violet",
        icon: "feather",
        cover: "",
        ...S.agentTemplates.email,
      },
      {
        id: "meetings",
        provider: "gemini",
        color: "green",
        icon: "message",
        cover: "garden-bridge",
        ...S.agentTemplates.meetings,
      },
      {
        id: "documents",
        provider: "gemini",
        color: "violet",
        icon: "file",
        cover: "language-model",
        ...S.agentTemplates.documents,
      },
    ] as const satisfies readonly {
      id: AgentTemplateId;
      provider: CliBackendId;
      color: AgentColor;
      icon: AgentIcon;
      cover: AgentCover;
      name: string;
      role: string;
      purpose: string;
      description: string;
      contextFileTypes: readonly string[];
      harness: Readonly<AgentDraft["harness"]>;
    }[]
  ).map((template) =>
    Object.freeze({
      ...template,
      harness: Object.freeze({ ...template.harness }),
      contextFileTypes: Object.freeze([...template.contextFileTypes]),
    }),
  ),
);

export type AgentTemplate = (typeof AGENT_TEMPLATES)[number];

export function createAgentTemplateDraft(id: AgentTemplateId): AgentDraft {
  const template = AGENT_TEMPLATES.find((template) => template.id === id)!;
  return {
    ...createAgentDraft(),
    identity: {
      name: template.name,
      role: template.role,
      description: template.purpose,
      color: template.color,
      icon: template.icon,
      cover: template.cover,
    },
    backend: backendFor(template.provider, BACKENDS[template.provider].models[0].id),
    harness: { ...template.harness },
  };
}
