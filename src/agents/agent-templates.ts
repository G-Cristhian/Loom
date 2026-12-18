import { S } from "../strings.js";
import { BACKENDS, backendFor, type AgentColor, type CliBackendId } from "./agent-data.js";
import { createAgentDraft, type AgentDraft } from "./agent.js";

export type AgentTemplateId = keyof typeof S.agentTemplates;

export const AGENT_TEMPLATES = Object.freeze(([
  { id: "research", provider: "claude", color: "blue", ...S.agentTemplates.research },
  { id: "codeReview", provider: "codex", color: "green", ...S.agentTemplates.codeReview },
  { id: "email", provider: "claude", color: "violet", ...S.agentTemplates.email },
  { id: "meetings", provider: "gemini", color: "green", ...S.agentTemplates.meetings },
  { id: "documents", provider: "gemini", color: "violet", ...S.agentTemplates.documents },
] as const satisfies readonly {
  id: AgentTemplateId; provider: CliBackendId; color: AgentColor;
  name: string; role: string; description: string;
  contextFileTypes: readonly string[]; harness: Readonly<AgentDraft["harness"]>;
}[]).map((template) => Object.freeze({
  ...template,
  harness: Object.freeze({ ...template.harness }),
  contextFileTypes: Object.freeze([...template.contextFileTypes]),
})));

export type AgentTemplate = typeof AGENT_TEMPLATES[number];

/** Each pick owns every nested object, including the defaults with all tools off. */
export function createAgentTemplateDraft(id: AgentTemplateId): AgentDraft {
  const template = AGENT_TEMPLATES.find((template) => template.id === id)!;
  return {
    ...createAgentDraft(),
    identity: { name: template.name, role: template.role, color: template.color },
    backend: backendFor(template.provider, BACKENDS[template.provider].models[0].id),
    harness: { ...template.harness },
  };
}
