// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { S } from "../src/strings";
import { App } from "../ui/src/App";
import { listAgents } from "../ui/src/lib/agent-store";
import { deferred } from "./agent-fixtures.js";
import { attachedNames, button, installFakeBridge, section, select, textbox } from "./fake-bridge.js";

import { HARNESS_BLOCKS, MEMORY_CATEGORIES } from "../src/agents/agent-data.js";
import { harnessToConfig } from "../src/agents/harness-config.js";

let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => { bridge = await installFakeBridge(); });

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); history.replaceState(null, "", "#/"); });

async function openBuilder() {
  const user = userEvent.setup();
  const view = render(createElement(App));
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(button(S.builder.templatePicker.blank));
  return { user, ...view };
}

function skillList(attached: boolean) { return within(screen.getByRole("region", { name: attached ? S.skills.attached : S.skills.available })); }
function skillRow(name: string, attached: boolean) { return within(skillList(attached).getByText(name).closest("li")!); }

it("hides the Codex command field and conflicting hint while preserving the saved list across backend changes", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(section("tools"));
  fireEvent.change(textbox(S.tools.allowedCommands), { target: { value: "git\nnpm" } });
  expect(screen.getByText(S.tools.terminalHints.allowed)).toBeTruthy();
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "codex");
  await user.click(section("tools"));
  expect(screen.queryByRole("textbox", { name: S.tools.allowedCommands })).toBeNull();
  expect(screen.queryByText(S.tools.terminalHints.allowed)).toBeNull();
  expect(screen.getByText(S.tools.codexTerminalHint)).toBeTruthy();
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "claude");
  await user.click(section("tools"));
  expect(textbox(S.tools.allowedCommands).value).toBe("git\nnpm");
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "codex");
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.save.mock.calls[0][0].tools.terminal.allowedCommands).toBe("git\nnpm");
  expect((await listAgents())[0].tools.terminal.allowedCommands).toBe("git\nnpm");
  expect(screen.queryByText("git npm")).toBeNull();
});

it.each(["claude", "codex", "gemini"] as const)("shows the %s guardrail limitation only with rules present", async (backend) => {
  const { user } = await openBuilder();
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), backend);
  await user.click(section("guardrails"));
  expect(screen.getByText(S.guardrails.editorHint)).toBeTruthy();
  expect(screen.queryByText(S.guardrails.backendHints.codex)).toBeNull();
  expect(screen.queryByText(S.guardrails.backendHints.gemini)).toBeNull();
  await user.click(button(S.guardrails.add));
  for (const id of ["codex", "gemini"] as const) expect(!!screen.queryByText(S.guardrails.backendHints[id])).toBe(backend === id);
  await user.click(button(S.guardrails.delete));
  expect(screen.queryByText(S.guardrails.backendHints.codex)).toBeNull();
  expect(screen.queryByText(S.guardrails.backendHints.gemini)).toBeNull();
});

it("shows the backend limitation for global guardrails too", async () => {
  await bridge.settingsStore.setGuardrails([{ id: "global", name: "Private", type: "secrets", enabled: true, action: "flag" }]);
  const { user } = await openBuilder();
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "codex");
  await user.click(section("guardrails"));
  expect(await screen.findByText(S.guardrails.backendHints.codex)).toBeTruthy();
});

it("opens in the main panel and navigates all nine sections", async () => {
  const { user } = await openBuilder();
  expect(within(screen.getByRole("main")).getByRole("heading", { name: S.builder.title })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  expect(screen.getByRole("tablist", { name: S.builder.navigation }).querySelectorAll("button")).toHaveLength(9);
  for (const key of Object.keys(S.builder.sections) as (keyof typeof S.builder.sections)[]) {
    await user.click(section(key));
    expect(screen.getByRole("heading", { name: S.builder.sections[key], level: 2 })).toBeTruthy();
    expect(section(key).getAttribute("aria-selected")).toBe("true");
  }
});

it("fills identity and resets the model when changing backends", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  await user.type(textbox(S.identity.role), "Code helper");
  await user.click(screen.getByRole("radio", { name: S.identity.colors.violet }));
  await user.click(section("backend"));
  for (const [backend, model] of [["claude", "claude-opus-5-5"], ["codex", "gpt-6-astra"], ["gpt", "gpt-4.1-mini"]]) {
    await user.selectOptions(select(S.backend.picker), backend);
    await user.selectOptions(select(S.backend.model), model);
    expect(select(S.backend.model).value).toBe(model);
  }
  await user.selectOptions(select(S.backend.picker), "codex");
  expect(select(S.backend.model).value).toBe("auto");
  expect(screen.queryByRole("option", { name: S.backend.models.gpt41mini })).toBeNull();
  await user.click(section("identity"));
  expect(textbox(S.identity.name).value).toBe("Ada");
  expect(textbox(S.identity.role).value).toBe("Code helper");
  expect(screen.getByRole("radio", { name: S.identity.colors.violet }).getAttribute("aria-checked")).toBe("true");
});

it.each([
  ["claude", [["claude-sonnet-5-5", "Claude Sonnet 5.5"], ["claude-opus-5-5", "Claude Opus 5.5"]]],
  ["codex", [["auto", S.backend.codex.automatic], ["gpt-6.1-terra", "gpt-6.1-terra"], ["gpt-6.1-sol", "gpt-6.1-sol"], ["gpt-6-astra", "gpt-6-astra"], ["gpt-6-sol", "gpt-6-sol"], ["gpt-6-luna", "gpt-6-luna"], ["gpt-5.6-luna", "gpt-5.6-luna"]]],
  ["gemini", [["gemini-3.8-flash", "Gemini 3.8 Flash"], ["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"]]],
  ["gpt", [["gpt-4.1", "GPT-4.1"], ["gpt-4.1-mini", "GPT-4.1 Mini"]]],
] as const)("shows the approved %s models in order and saves the first by default", async (backend, models) => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(section("backend"));
  expect(select(S.backend.model).value).toBe("claude-sonnet-5-5");
  await user.selectOptions(select(S.backend.picker), backend);
  await waitFor(() => expect([...select(S.backend.model).options].map((option) => [option.value, option.textContent])).toEqual(models));
  expect(select(S.backend.model).value).toBe(models[0][0]);
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.save.mock.calls[0][0].backend.model).toBe(models[0][0]);
});

it("requires a name, jumps to Identity, and focuses the inline error field", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "   ");
  await user.click(section("tools"));
  await user.click(button(S.builder.save));
  expect(screen.getByRole("alert").textContent).toBe(S.identity.nameError);
  expect(textbox(S.identity.name).getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(textbox(S.identity.name));
  expect(await listAgents()).toEqual([]);
  await user.type(textbox(S.identity.name), "Ada");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("applies all templates and confirms before replacing existing instructions", async () => {
  const { user } = await openBuilder();
  await user.click(section("harness"));
  await user.click(button(S.harness.templates.coding));
  expect(screen.queryByRole("dialog")).toBeNull();
  for (const key of HARNESS_BLOCKS) expect(textbox(S.harness.blocks[key]).value).toBe(S.harness.templateText.coding[key]);
  await user.click(button(S.harness.templates.study));
  expect(screen.getByRole("dialog", { name: S.harness.replaceTitle })).toBeTruthy();
  await user.click(button(S.harness.keep));
  expect(textbox(S.harness.blocks.does).value).toBe(S.harness.templateText.coding.does);
  expect(document.activeElement).toBe(button(S.harness.templates.study));
  for (const template of ["study", "blank"] as const) {
    await user.click(screen.getByRole("button", { name: S.harness.templates[template] }));
    await user.click(button(S.harness.replace));
    for (const key of HARNESS_BLOCKS) expect(textbox(S.harness.blocks[key]).value).toBe(S.harness.templateText[template][key]);
  }
});

it("syncs the form and raw editor in both directions without losing whitespace", async () => {
  const { user } = await openBuilder();
  await user.click(section("harness"));
  const harness = { does: "Build tools.\n\n", always: "\nRun tests.  ", never: "Guess.", communicates: "Use examples." };
  for (const key of HARNESS_BLOCKS) fireEvent.change(textbox(S.harness.blocks[key]), { target: { value: harness[key] } });
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  expect(textbox(S.harness.rawLabel).value).toBe(harnessToConfig(harness));
  const changed = { ...harness, does: "Review tools.\n\n" };
  fireEvent.change(textbox(S.harness.rawLabel), { target: { value: harnessToConfig(changed) } });
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  for (const key of HARNESS_BLOCKS) expect(textbox(S.harness.blocks[key]).value).toBe(changed[key]);
  await user.type(textbox(S.harness.blocks.never), " Invent results.");
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  expect(textbox(S.harness.rawLabel).value).toContain("Guess. Invent results.");
});

it("keeps invalid raw text, blocks form switching and saving, and preserves the last valid form", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(section("harness"));
  await user.click(button(S.harness.templates.coding));
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  const valid = textbox(S.harness.rawLabel).value;
  const invalid = valid.replace(`## ${S.harness.blocks.always}`, "## Renamed heading");
  fireEvent.change(textbox(S.harness.rawLabel), { target: { value: invalid } });
  expect(within(screen.getByRole("tabpanel", { name: S.builder.sections.harness })).getByRole("alert").textContent).toBe(S.harness.rawError);
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  expect(textbox(S.harness.rawLabel).value).toBe(invalid);
  await user.click(section("preview"));
  await user.type(textbox(S.preview.prompt), "Hello.");
  expect(button(S.preview.send).disabled).toBe(true);
  await user.click(button(S.builder.save));
  expect(textbox(S.harness.rawLabel).value).toBe(invalid);
  expect(section("harness").getAttribute("aria-selected")).toBe("true");
  expect(await listAgents()).toEqual([]);
  await user.click(button(S.harness.templates.blank));
  await user.click(button(S.harness.keep));
  expect(textbox(S.harness.rawLabel).value).toBe(invalid);
  fireEvent.change(textbox(S.harness.rawLabel), { target: { value: valid } });
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  for (const key of HARNESS_BLOCKS) expect(textbox(S.harness.blocks[key]).value).toBe(S.harness.templateText.coding[key]);
});

it("adds, removes, and reorders skills by click and keyboard", async () => {
  const { user } = await openBuilder();
  await user.click(section("skills"));
  await user.click(skillRow(S.skills.names.testing, false).getByRole("button", { name: S.skills.add }));
  skillRow(S.skills.names.review, false).getByRole("button", { name: S.skills.add }).focus();
  await user.keyboard("{Enter}");
  await user.click(skillRow(S.skills.names.debug, false).getByRole("button", { name: S.skills.add }));
  expect(attachedNames()).toEqual([S.skills.names.testing, S.skills.names.review, S.skills.names.debug]);
  skillRow(S.skills.names.debug, true).getByRole("button", { name: S.skills.up }).focus();
  await user.keyboard(" ");
  expect(attachedNames()).toEqual([S.skills.names.testing, S.skills.names.debug, S.skills.names.review]);
  await user.click(skillRow(S.skills.names.testing, true).getByRole("button", { name: S.skills.down }));
  await user.click(skillRow(S.skills.names.testing, true).getByRole("button", { name: S.skills.remove }));
  expect(attachedNames()).toEqual([S.skills.names.debug, S.skills.names.review]);
  await user.click(section("identity"));
  await user.type(textbox(S.identity.name), "Ordered");
  await user.click(button(S.builder.save));
  expect((await listAgents())[0].skills).toEqual(["debug", "review"]);
});

it("supports native drag and drop to add, reorder, and remove skills", async () => {
  const { user } = await openBuilder();
  await user.click(section("skills"));
  const values = new Map<string, string>();
  const dataTransfer = { setData: (key: string, value: string) => values.set(key, value), getData: (key: string) => values.get(key) ?? "", effectAllowed: "" };
  function drag(name: string, attached: boolean, target: Element) {
    const source = skillList(attached).getByText(name).closest("li")!;
    fireEvent.dragStart(source, { dataTransfer });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
  }
  const attached = screen.getByRole("region", { name: S.skills.attached });
  drag(S.skills.names.review, false, attached);
  drag(S.skills.names.testing, false, attached);
  drag(S.skills.names.testing, true, skillList(true).getByText(S.skills.names.review).closest("li")!);
  expect(attachedNames()).toEqual([S.skills.names.testing, S.skills.names.review]);
  drag(S.skills.names.testing, true, skillList(true).getByText(S.skills.names.testing).closest("li")!);
  expect(attachedNames()).toEqual([S.skills.names.testing, S.skills.names.review]);
  drag(S.skills.names.review, true, screen.getByRole("region", { name: S.skills.available }));
  expect(attachedNames()).toEqual([S.skills.names.testing]);
  values.set("application/x-loom-skill", "unrecognized");
  fireEvent.drop(attached, { dataTransfer });
  expect(attachedNames()).toEqual([S.skills.names.testing]);
});

it("toggles all five memory categories, keeps seed context, and persists tool permissions", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Study helper");
  await user.click(section("memory"));
  for (const key of MEMORY_CATEGORIES) {
    const toggle = screen.getByRole("checkbox", { name: S.memory.categories[key] });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  }
  await user.click(screen.getByRole("checkbox", { name: S.memory.categories.corrections }));
  await user.type(textbox(S.memory.seed), "We are studying compilers.");
  await user.click(section("tools"));
  expect(select(S.tools.githubPermission).disabled).toBe(true);
  expect(select(S.tools.terminalPermission).value).toBe("allowed");
  expect(textbox(S.tools.allowedCommands).value).toBe("");
  expect(select(S.tools.terminalPermission).disabled).toBe(false);
  expect(screen.queryByRole("checkbox", { name: S.tools.names.terminal })).toBeNull();
  for (const name of [S.tools.names.github, S.tools.names.canvas, S.tools.names.files, S.tools.names.web]) await user.click(screen.getByRole("checkbox", { name }));
  await user.selectOptions(select(S.tools.githubPermission), "write");
  const canvasRow = screen.getByRole("checkbox", { name: S.tools.names.canvas }).closest(".tool-row")!;
  expect(within(canvasRow as HTMLElement).queryByRole("combobox")).toBeNull();
  expect(within(canvasRow as HTMLElement).getByText(S.tools.permissions.read)).toBeTruthy();
  await user.type(textbox(S.tools.directory), "/home/student/project");
  await user.selectOptions(select(S.tools.terminalPermission), "allowed");
  await user.type(textbox(S.tools.allowedCommands), "npm test\nnpm run build");
  await user.selectOptions(select(S.tools.terminalPermission), "full");
  expect(screen.queryByRole("textbox", { name: S.tools.allowedCommands })).toBeNull();
  await user.selectOptions(select(S.tools.terminalPermission), "none");
  await user.selectOptions(select(S.tools.terminalPermission), "allowed");
  expect(textbox(S.tools.allowedCommands).value).toBe("npm test\nnpm run build");
  await user.click(section("memory"));
  expect(textbox(S.memory.seed).value).toBe("We are studying compilers.");
  await user.click(button(S.builder.save));
  const saved = (await listAgents())[0];
  expect(saved.memory).toEqual({ enabled: false, categories: { decisions: true, corrections: false, preferences: true, domain: true, history: true }, seed: "We are studying compilers." });
  expect(saved.tools).toEqual({
    custom: [],
    github: { enabled: true, permission: "write" }, canvas: { enabled: true },
    files: { enabled: true, directory: "/home/student/project" }, web: { enabled: true },
    terminal: { permission: "allowed", allowedCommands: "npm test\nnpm run build" },
  });
}, 30_000);

it("simulates a response containing the prompt and the current harness without a network call", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { user } = await openBuilder();
  await user.click(section("harness"));
  await user.click(button(S.harness.templates.study));
  await user.click(section("preview"));
  expect(button(S.preview.send).disabled).toBe(true);
  await user.type(textbox(S.preview.prompt), "Explain parsing.{Enter}");
  const response = screen.getByRole("status", { name: S.preview.response });
  expect(response.textContent).toContain("Explain parsing.");
  expect(response.textContent).toContain(harnessToConfig(S.harness.templateText.study));
  expect(fetch).not.toHaveBeenCalled();
  await user.click(section("identity"));
  await user.click(section("preview"));
  expect(textbox(S.preview.prompt).value).toBe("Explain parsing.");
  expect(screen.getByRole("status", { name: S.preview.response }).textContent).toBe(response.textContent);
});

it("saves a card with name, role, and model, hides the home empty state, and reloads from storage", async () => {
  const { user, unmount } = await openBuilder();
  await user.type(textbox(S.identity.name), " Ada ");
  await user.type(textbox(S.identity.role), "Code helper");
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "codex");
  await user.selectOptions(select(S.backend.model), "gpt-6-astra");
  await user.click(button(S.builder.save));
  await waitFor(() => expect(screen.queryByRole("heading", { name: S.builder.title })).toBeNull());
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  const saved = (await listAgents())[0];
  expect(saved.identity.name).toBe("Ada");
  expect(saved.backend).toEqual({ id: "codex", model: "gpt-6-astra", authMethod: "cli" });
  expect(saved.id).toBeTruthy();
  expect(Number.isFinite(Date.parse(saved.createdAt))).toBe(true);
  function checkCard() {
    const library = within(screen.getByRole("complementary"));
    expect(library.getByRole("heading", { name: S.nav.agentLibrary })).toBeTruthy();
    const card = library.getByRole("heading", { name: "Ada" }).closest("li")!;
    expect(within(card).getByText("Code helper")).toBeTruthy();
    expect(within(card).getByText(S.backend.models.astra6)).toBeTruthy();
  }
  checkCard();
  unmount();
  render(createElement(App));
  await screen.findByRole("heading", { name: "Ada" });
  checkCard();
  expect(screen.queryByText(S.home.noAgents)).toBeNull();
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(button(S.builder.templatePicker.blank));
  await user.type(textbox(S.identity.name), "Second agent");
  await user.click(button(S.builder.save));
  expect((await listAgents()).map((agent) => agent.identity.name)).toEqual(["Ada", "Second agent"]);
});

it("cancels without saving and opens a fresh draft next time", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Unsaved agent");
  await user.click(section("harness"));
  await user.click(button(S.harness.templates.coding));
  await user.click(button(S.builder.cancel));
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(bridge.save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(button(S.builder.templatePicker.blank));
  expect(textbox(S.identity.name).value).toBe("");
  await user.click(section("harness"));
  expect(textbox(S.harness.blocks.does).value).toBe("");
});

it("keeps the draft open after a failed save and allows retry", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  bridge.save.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(button(S.builder.save));
  expect(screen.getByRole("alert").textContent).toBe(S.builder.saveError);
  expect(textbox(S.identity.name).value).toBe("Ada");
  await user.click(button(S.builder.save));
  expect(await listAgents()).toHaveLength(1);
});

it("opens home with an empty library when the file store returns no usable agents", async () => {
  render(createElement(App));
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  await waitFor(() => expect(bridge.list).toHaveBeenCalledOnce());
});

it("focuses Name on opening, then leaves focus on section tabs during navigation", async () => {
  const { user } = await openBuilder();
  expect(document.activeElement).toBe(textbox(S.identity.name));
  await user.click(section("backend"));
  await user.click(section("identity"));
  expect(document.activeElement).toBe(section("identity"));
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(section("backend"));
  expect(section("backend").getAttribute("aria-selected")).toBe("true");
});

it("blocks saving with an empty enabled directory and focuses the field in Tools", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(section("tools"));
  await user.click(screen.getByRole("checkbox", { name: S.tools.names.files }));
  await user.type(textbox(S.tools.directory), "   ");
  await user.click(section("memory"));
  await user.click(button(S.builder.save));
  expect(section("tools").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe(S.tools.directoryError);
  expect(document.activeElement).toBe(textbox(S.tools.directory));
  expect(textbox(S.tools.directory).getAttribute("aria-invalid")).toBe("true");
  expect(await listAgents()).toEqual([]);
  await user.type(textbox(S.tools.directory), "/tmp/project");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.clear(textbox(S.tools.directory));
  expect(screen.getByRole("alert").textContent).toBe(S.tools.directoryError);
  await user.click(screen.getByRole("checkbox", { name: S.tools.names.files }));
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(button(S.builder.save));
  expect((await listAgents())[0].tools.files.enabled).toBe(false);
  expect((await listAgents())[0].tools.terminal).toEqual({ permission: "allowed", allowedCommands: "" });
});

it("shows and logs a generic error for failures outside storage writes", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  bridge.save.mockResolvedValueOnce({ ok: false, code: "invalid" });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await user.click(button(S.builder.save));
  expect(screen.getByRole("alert").textContent).toBe(S.common.error);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ code: "invalid" }));
  expect(textbox(S.identity.name).value).toBe("Ada");
  expect(await listAgents()).toEqual([]);
  await user.click(button(S.builder.save));
  expect(await listAgents()).toHaveLength(1);
});

it.each([
  [S.nav.agents, S.nav.agentLibrary], [S.nav.projects, S.nav.projects],
])("confirms before a changed draft leaves for %s", async (destination, heading) => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Unsaved");
  const link = within(screen.getByRole("navigation")).getByRole("link", { name: destination });
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  expect(within(dialog).getByRole("button", { name: S.common.close })).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: S.builder.stay }));
  expect(textbox(S.identity.name).value).toBe("Unsaved");
  await waitFor(() => expect(location.hash).toBe(NEW_AGENT_ROUTE));
  await user.click(link);
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(button(S.builder.discard));
  expect(screen.queryByRole("heading", { name: S.builder.title })).toBeNull();
  expect(within(screen.getByRole("main")).getByRole("heading", { name: heading })).toBeTruthy();
  expect(await listAgents()).toEqual([]);
});

it("guards browser Back, restores a declined draft, and follows Back after confirmation", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Unsaved");
  history.back();
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(location.hash).toBe(NEW_AGENT_ROUTE));
  expect(textbox(S.identity.name).value).toBe("Unsaved");
  history.back();
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(button(S.builder.discard));
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  history.forward();
  await screen.findByRole("heading", { name: S.builder.templatePicker.title });
  await user.click(button(S.builder.templatePicker.blank));
  expect(textbox(S.identity.name).value).toBe("");
});

it("guards direct hash changes containing invalid raw edits", async () => {
  const { user } = await openBuilder();
  await user.click(section("harness"));
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  fireEvent.change(textbox(S.harness.rawLabel), { target: { value: "Unfinished instructions" } });
  location.hash = "#/unknown-route";
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(button(S.common.close));
  expect(textbox(S.harness.rawLabel).value).toBe("Unfinished instructions");
  await waitFor(() => expect(location.hash).toBe(NEW_AGENT_ROUTE));
  await user.click(button(S.builder.cancel));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(location.hash).toBe("#/");
  expect(await listAgents()).toEqual([]);
});

it("allows Back without confirmation after a draft is restored to its initial values", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Removed");
  await user.clear(textbox(S.identity.name));
  history.back();
  await screen.findByText(S.home.noAgents);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends an optional password only through the bridge and keeps it out of agent data and browser storage", async () => {
  const { user } = await openBuilder();
  const write = vi.spyOn(Storage.prototype, "setItem");
  await user.type(textbox(S.identity.name), "Keyed agent");
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "gpt");
  const input = screen.getByLabelText(S.backend.apiKey) as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(input.required).toBe(false);
  expect(screen.getByText(S.backend.apiKeyHint)).toBeTruthy();
  await user.type(input, "private-test-key");
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Keyed agent" });
  expect(bridge.save).toHaveBeenCalledTimes(1);
  const [agent, apiKey] = bridge.save.mock.calls[0];
  expect(apiKey).toBe("private-test-key");
  expect(JSON.stringify(agent)).not.toContain(apiKey);
  expect(agent).not.toHaveProperty("id");
  expect(agent).not.toHaveProperty("createdAt");
  expect((await listAgents())[0].hasApiKey).toBe(true);
  expect(JSON.stringify(await listAgents())).not.toContain(apiKey);
  expect(write).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it("shows a keychain error, retains the draft, and lets the user retry without a key", async () => {
  const { user } = await openBuilder();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "private-test-key");
  bridge.save.mockResolvedValueOnce({ ok: false, code: "keychain" });
  await user.click(button(S.builder.save));
  expect(screen.getByRole("alert").textContent).toBe(S.builder.keychainError);
  expect(screen.getByRole("heading", { name: S.builder.title })).toBeTruthy();
  expect(await listAgents()).toEqual([]);
  expect(log).not.toHaveBeenCalled();
  await user.clear(screen.getByLabelText(S.backend.apiKey));
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.save.mock.calls[1][1]).toBeUndefined();
});

it("treats typing only an API key as an unsaved change", async () => {
  const { user } = await openBuilder();
  await user.click(section("backend"));
  await user.selectOptions(select(S.backend.picker), "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "private-test-key");
  await user.click(screen.getByRole("link", { name: S.nav.projects }));
  const dialog = await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(within(dialog).getByRole("button", { name: S.builder.stay }));
  expect((screen.getByLabelText(S.backend.apiKey) as HTMLInputElement).value).toBe("private-test-key");
  expect(bridge.save).not.toHaveBeenCalled();
});

it("logs only a generic error when the transport rejects with private details", async () => {
  const { user } = await openBuilder();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await user.type(textbox(S.identity.name), "Ada");
  bridge.save.mockRejectedValueOnce(new Error("private-test-key /private/path"));
  await user.click(button(S.builder.save));
  expect(screen.getByRole("alert").textContent).toBe(S.common.error);
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: S.common.error }));
  expect(log.mock.calls.map(String).join()).not.toMatch(/private-test-key|private\/path/);
});

function pauseNextSave() {
  const paused = deferred();
  const save = bridge.save.getMockImplementation()!;
  bridge.save.mockImplementationOnce(async (...args) => { await paused.promise; return save(...args); });
  return paused.resolve;
}

it("awaits a pending save and prevents duplicate submissions", async () => {
  const { user } = await openBuilder();
  const finish = pauseNextSave();
  await user.type(textbox(S.identity.name), "Ada");
  const save = button(S.builder.save);
  await user.click(save);
  expect(save.disabled).toBe(true);
  expect(screen.getByRole("heading", { name: S.builder.title })).toBeTruthy();
  expect(bridge.list).toHaveBeenCalledOnce();
  await user.click(save);
  expect(bridge.save).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); });
  await screen.findByRole("heading", { name: "Ada" });
  expect(bridge.list).toHaveBeenCalledOnce();
});

it("does not close a newer draft when a pending save from an earlier builder finishes", async () => {
  const { user } = await openBuilder();
  const finish = pauseNextSave();
  await user.type(textbox(S.identity.name), "Ada");
  await user.click(button(S.builder.save));
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(button(S.builder.discard));
  await user.click(screen.getByRole("link", { name: S.home.newAgent }));
  await user.click(button(S.builder.templatePicker.blank));
  await user.type(textbox(S.identity.name), "New draft");
  await act(async () => { finish(); });
  await screen.findByRole("heading", { name: "Ada" });
  expect(textbox(S.identity.name).value).toBe("New draft");
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
});

it("uses the saved result without another library load", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Ada");
  bridge.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Ada" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { name: S.builder.title })).toBeNull();
  expect(bridge.save).toHaveBeenCalledTimes(1);
});

it("offers Gemini's two stable models and shared connection panel without a per-agent key", async () => {
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Gemini Agent");
  await user.click(section("backend"));
  expect(screen.getByRole("option", { name: S.backend.names.gemini }).getAttribute("value")).toBe("gemini");
  await user.selectOptions(select(S.backend.picker), "gemini");
  expect(select(S.backend.model).value).toBe("gemini-3.8-flash");
  expect([...select(S.backend.model).options].map((option) => option.value)).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  await screen.findByText(S.settings.geminiKey.disconnected);
  expect(screen.getByRole("button", { name: S.settings.geminiKey.save })).toBeTruthy();
  expect(screen.getByRole("link", { name: S.settings.geminiKey.keyPage })).toBeTruthy();
  expect(screen.queryByText(S.backend.apiKeyHint)).toBeNull();
  await user.selectOptions(select(S.backend.model), "gemini-3.5-flash-lite");
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Gemini Agent" });
  expect(bridge.save).toHaveBeenCalledOnce();
  expect(bridge.save.mock.calls[0][0].backend).toEqual({ id: "gemini", model: "gemini-3.5-flash-lite", authMethod: "cli" });
  expect(bridge.save.mock.calls[0][1]).toBeUndefined();
  expect(bridge.keychain.set).not.toHaveBeenCalled();
});

it("configures helper agents and the session call limit", async () => {
  await bridge.store.save({ ...((await import("./agent-fixtures.js")).draft("Researcher")) });
  const { user } = await openBuilder();
  await user.type(textbox(S.identity.name), "Lead");
  await user.click(section("helpers"));
  await user.click(await screen.findByRole("checkbox", { name: "Researcher" }));
  const limit = screen.getByRole("spinbutton", { name: S.helpers.maxCalls }) as HTMLInputElement;
  expect(limit.value).toBe("5"); fireEvent.change(limit, { target: { value: "12" } });
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Lead" });
  expect(bridge.save.mock.calls.at(-1)?.[0].helpers).toEqual({ agentIds: ["researcher"], maxCalls: 12 });
});
