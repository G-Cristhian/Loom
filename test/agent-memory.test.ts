import { expect, it } from "vitest";
import { createAgentDraft } from "../src/agents/agent.js";
import { AGENT_TEMPLATES, createAgentTemplateDraft } from "../src/agents/agent-templates.js";
import { recoverAgent, validAgentInput } from "../src/agents/agent-validation.js";
import { appendMemoryText, memoryBlock, memoryEntry, memoryRequest, memoryTimestamp, nothingNew, NOTHING_NEW } from "../src/agents/agent-memory.js";
import { S } from "../src/strings.js";
import { agentInput, draft, savedAgent } from "./agent-fixtures.js";

it("defaults memory off for new drafts, every template, and old saved agents", () => {
  expect(createAgentDraft().memory.enabled).toBe(false);
  for (const template of AGENT_TEMPLATES) expect(createAgentTemplateDraft(template.id).memory.enabled).toBe(false);
  const agent = agentInput(savedAgent());
  const { enabled: _, ...oldMemory } = agent.memory;
  expect(recoverAgent({ ...agent, memory: oldMemory })?.memory).toEqual(agent.memory);
  expect(recoverAgent({ ...agent, memory: { ...agent.memory, enabled: true } })?.memory.enabled).toBe(true);
});

it.each([undefined, null, 0, 1, "true", "false", {}, []])("rejects non-boolean enabled on save: %#", (enabled) => {
  const agent = draft();
  expect(validAgentInput({ ...agent, memory: { ...agent.memory, enabled } })).toBe(false);
  expect(validAgentInput({ ...agentInput(savedAgent()), memory: { ...agent.memory, enabled } })).toBe(false);
});

it.each([true, false])("accepts strict boolean enabled=%s", (enabled) => {
  const agent = draft();
  expect(validAgentInput({ ...agent, memory: { ...agent.memory, enabled } })).toBe(true);
});

it("formats the supplied local date with padded calendar fields and minutes", () => {
  expect(memoryTimestamp(new Date(2026, 0, 2, 3, 4, 59))).toBe("2026-01-02 03:04");
  expect(memoryTimestamp(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31 23:59");
  expect(memoryEntry("  - New fact. \n", new Date(2026, 0, 2, 3, 4))).toBe("## 2026-01-02 03:04\n\n- New fact.\n");
});

it.each(["", " \n\t", NOTHING_NEW, "nothing_new", " NOTHING_NEW. \n", "`NOTHING_NEW`", "`nothing_new`.", "```\nNOTHING_NEW\n```", "`NOTHING_NEW.`"])("detects nothing new: %#", (reply) => {
  expect(nothingNew(reply)).toBe(true);
});
it.each(["- A new fact.", "NOTHING_NEW but also something", "- NOTHING_NEW", "`NOTHING_NEW", "NOTHING_NEW.."])("preserves substantive replies: %#", (reply) => {
  expect(nothingNew(reply)).toBe(false);
});

it.each([[false, "Notes"], [true, ""], [true, " \n\t"]] as const)("omits a memory block for enabled=%s and text=%j", (enabled, text) => {
  expect(memoryBlock(enabled, text)).toBe("");
});
it("builds memory before subsequent instructions without changing the saved text", () => {
  expect(memoryBlock(true, "  Notes\n")).toBe(`# ${S.memory.heading}\n${S.memory.intro}\n\n  Notes\n\n\n`);
});
it("uses selected category labels or all five when none are selected", () => {
  const categories = createAgentDraft().memory.categories;
  expect(memoryRequest(categories)).toBe(S.memory.request(Object.values(S.memory.categories).join(", "), NOTHING_NEW));
  expect(memoryRequest({ ...categories, domain: true, history: true })).toBe(S.memory.request("Domain knowledge, Task history", NOTHING_NEW));
});
it("inserts the separator only when current memory is nonempty, preserving existing newlines", () => {
  expect(appendMemoryText("", "## Entry\n")).toBe("## Entry\n");
  expect(appendMemoryText("Seed", "## Entry\n")).toBe("Seed\n\n## Entry\n");
  expect(appendMemoryText("Existing\n", "## Entry\n")).toBe("Existing\n\n\n## Entry\n");
});
