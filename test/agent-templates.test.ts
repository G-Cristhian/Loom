import { expect, it } from "vitest";
import { AGENT_TEMPLATES, createAgentTemplateDraft } from "../src/agents/agent-templates.js";
import { AGENT_COLORS, BACKENDS, backendFor, HARNESS_BLOCKS } from "../src/agents/agent-data.js";
import { createAgentDraft } from "../src/agents/agent.js";
import { validAgentInput } from "../src/agents/agent-validation.js";
import { configToHarness, harnessToConfig } from "../src/agents/harness-config.js";
import { S } from "../src/strings.js";

const providers = {
  research: "claude",
  codeReview: "codex",
  email: "claude",
  meetings: "gemini",
  documents: "gemini",
} as const;

it("bundles exactly five templates with unique ids", () => {
  expect(AGENT_TEMPLATES.map(({ id }) => id)).toEqual(Object.keys(providers));
  expect(new Set(AGENT_TEMPLATES.map(({ id }) => id)).size).toBe(5);
});

it.each(AGENT_TEMPLATES)(
  "$id passes save validation with the recommended first model and all capabilities off",
  (template) => {
    const draft = createAgentTemplateDraft(template.id);
    const provider = providers[template.id];
    expect(validAgentInput(draft)).toBe(true);
    expect(configToHarness(harnessToConfig(draft.harness))).toEqual({
      ok: true,
      harness: draft.harness,
    });
    expect(template.provider).toBe(provider);
    expect(draft.backend).toEqual(backendFor(provider, BACKENDS[provider].models[0].id));
    expect(AGENT_COLORS).toContain(draft.identity.color);
    expect(draft.skills).toEqual([]);
    expect(draft.memory).toEqual(createAgentDraft().memory);
    expect(Object.values(draft.memory.categories).every((enabled) => !enabled)).toBe(true);
    expect(draft.tools).toEqual(createAgentDraft().tools);
    for (const tool of ["github", "canvas", "files", "web"] as const)
      expect(draft.tools[tool].enabled).toBe(false);
    expect(draft.tools.terminal).toEqual({ permission: "allowed", allowedCommands: "" });
  },
);

it.each(AGENT_TEMPLATES)("$id has non-empty wording and text file suggestions", (template) => {
  for (const value of [
    template.name,
    template.role,
    template.description,
    ...HARNESS_BLOCKS.map((block) => template.harness[block]),
  ]) {
    expect(value.trim().length).toBeGreaterThan(0);
  }
  expect(template.name).toContain("Agent");
  expect(template.role).not.toContain("\n");
  expect(template.contextFileTypes.length).toBeGreaterThan(0);
  for (const extension of template.contextFileTypes) {
    expect(extension).toMatch(/^\./);
    expect([".md", ".txt", ".csv", ".ts", ".py", ".vtt", ".srt"]).toContain(extension);
  }
});

it.each(AGENT_TEMPLATES)(
  "$id lists forbidden actions in a single sentence with one terminal period",
  (template) => {
    expect(template.harness.never).toMatch(/^[^.!?]+\.$/);
  },
);

it("freezes the template list without freezing the strings catalog", () => {
  expect(Object.isFrozen(AGENT_TEMPLATES)).toBe(true);
  expect(Object.isFrozen(S)).toBe(false);
  expect(Object.isFrozen(S.agentTemplates)).toBe(false);
});

it.each(AGENT_TEMPLATES)("$id freezes independent copies of its nested values", (template) => {
  const source = S.agentTemplates[template.id];
  expect(template).not.toBe(source);
  expect(template.harness).not.toBe(source.harness);
  expect(template.contextFileTypes).not.toBe(source.contextFileTypes);
  for (const value of [template, template.harness, template.contextFileTypes])
    expect(Object.isFrozen(value)).toBe(true);
  for (const value of [source, source.harness, source.contextFileTypes])
    expect(Object.isFrozen(value)).toBe(false);
});

it.each(AGENT_TEMPLATES)("$id returns independent mutable drafts at every level", (template) => {
  const first = createAgentTemplateDraft(template.id);
  const second = createAgentTemplateDraft(template.id);
  const original = structuredClone(first);
  const preset = structuredClone(template);
  expect(first).not.toBe(second);
  for (const key of Object.keys(first) as (keyof typeof first)[])
    if (typeof first[key] === "object") expect(first[key]).not.toBe(second[key]);
  expect(first.memory.categories).not.toBe(second.memory.categories);
  for (const key of Object.keys(first.tools) as (keyof typeof first.tools)[])
    expect(first.tools[key]).not.toBe(second.tools[key]);
  first.identity.name = "Edited agent";
  first.identity.role = "Edited role";
  first.backend.model = "edited";
  first.harness.does = "Edited instructions";
  first.skills.push("testing");
  first.memory.categories.domain = true;
  first.memory.seed = "Edited context";
  first.tools.github.enabled = true;
  first.tools.canvas.enabled = true;
  first.tools.files.enabled = true;
  first.tools.web.enabled = true;
  first.tools.terminal.permission = "full";
  expect(second).toEqual(original);
  expect(createAgentTemplateDraft(template.id)).toEqual(original);
  expect(template).toEqual(preset);
});
