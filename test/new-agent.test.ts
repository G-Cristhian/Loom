// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_AGENT_ROUTE, agentPath } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import { AGENT_TEMPLATES, createAgentTemplateDraft } from "../src/agents/agent-templates.js";
import { BACKENDS, HARNESS_BLOCKS } from "../src/agents/agent-data.js";
import { agentDraft, createAgentDraft } from "../src/agents/agent.js";
import { harnessToConfig } from "../src/agents/harness-config.js";
import { deferred, files, readJson } from "./agent-fixtures.js";
import {
  button,
  installFakeBridge,
  select,
  textbox,
  pickBackend,
  roleInput,
} from "./fake-bridge.js";

const text = S.builder.templatePicker;
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => {
  bridge = await installFakeBridge();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

function openPicker() {
  history.replaceState(null, "", NEW_AGENT_ROUTE);
  const user = userEvent.setup();
  render(createElement(App));
  return user;
}

function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shape);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shape(child)]));
  return value === null ? null : typeof value;
}

it("opens with Start blank and five named cards showing descriptions, providers, and text file types", () => {
  openPicker();
  const heading = screen.getByRole("heading", { name: text.title, level: 1 });
  const group = screen.getByRole("group", { name: text.title });
  expect(heading.id).not.toBe("");
  expect(group.getAttribute("aria-labelledby")).toBe(heading.id);
  expect(group.hasAttribute("aria-label")).toBe(false);
  expect(screen.queryByRole("button", { name: S.builder.save })).toBeNull();
  const choices = within(group);
  expect(
    choices.getAllByRole("button").map((card) => card.getAttribute("aria-labelledby")),
  ).toEqual(["template-blank-name", ...AGENT_TEMPLATES.map(({ id }) => `template-${id}-name`)]);
  expect(document.activeElement).toBe(button(text.blank));
  for (const template of AGENT_TEMPLATES) {
    const card = within(choices.getByRole("button", { name: template.name }));
    expect(card.getByText(template.description)).toBeTruthy();
    expect(card.getByText(text.recommended(BACKENDS[template.provider].label))).toBeTruthy();
    expect(card.getByText(text.contextFiles(template.contextFileTypes))).toBeTruthy();
  }
  expect(screen.queryByRole("textbox", { name: S.identity.name })).toBeNull();
});

it.each(["{Enter}", " "])("activates template cards using %j from the keyboard", async (key) => {
  const user = openPicker();
  await user.tab();
  expect(document.activeElement).toBe(button(S.agentTemplates.research.name));
  await user.keyboard(key);
  expect(textbox(S.identity.name).value).toBe(S.agentTemplates.research.name);
  expect(document.activeElement).toBe(textbox(S.identity.name));
});

it("Start blank uses the unchanged blank draft and supports keyboard activation", async () => {
  const user = openPicker();
  await user.keyboard("{Enter}");
  expect(textbox(S.identity.name).value).toBe("");
  expect(roleInput().value).toBe("");
  expect(
    screen.queryByText(
      text.startedHint(S.agentTemplates.research.name, S.agentTemplates.research.contextFileTypes),
    ),
  ).toBeNull();
  await user.type(textbox(S.identity.name), "Blank agent");
  await user.click(button(S.builder.save));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const expected = createAgentDraft();
  expected.identity.name = "Blank agent";
  expect(bridge.save).toHaveBeenCalledWith(expected, undefined);
  await screen.findByRole("heading", { name: expected.identity.name, level: 1 });
});

it.each(AGENT_TEMPLATES)(
  "$id fills the builder and saves through the existing path with the same payload and file shapes as blank",
  async (template) => {
    const blank = createAgentDraft();
    blank.identity.name = "Blank comparison";
    const blankSaved = await bridge.store.save(blank);
    const user = openPicker();
    await user.click(button(template.name));
    const expected = createAgentTemplateDraft(template.id);
    expect(textbox(S.identity.name).value).toBe(template.name);
    expect(roleInput().value).toBe(template.role);
    expect(
      screen
        .getByRole("radio", { name: S.identity.colors[template.color] })
        .getAttribute("aria-checked"),
    ).toBe("true");
    const hint = screen.getByText(text.startedHint(template.name, template.contextFileTypes));
    expect(hint.textContent).toBe(
      `Started from ${template.name}. Suggested context files: ${template.contextFileTypes.join(", ")}. After saving, add files in Context files on the agent's profile.`,
    );
    expect(screen.queryByRole("button", { name: S.contextFiles.add })).toBeNull();
    for (const block of HARNESS_BLOCKS)
      expect(textbox(S.harness.blocks[block]).value).toBe(template.harness[block]);
    expect(textbox(S.identity.description).value).toBe(template.purpose);
    expect(
      screen
        .getByRole("radio", { name: S.identity.icons[template.icon] })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(select(S.backend.model).value).toBe(BACKENDS[template.provider].models[0].id);
    await user.click(button(S.builder.save));
    await screen.findByRole("heading", { name: template.name, level: 1 });
    expect(bridge.save).toHaveBeenCalledExactlyOnceWith(expected, undefined);
    const payload = bridge.save.mock.calls[0][0];
    expect(shape(payload)).toEqual(shape(blank));
    expect(payload).not.toHaveProperty("templateId");
    const saved = (await bridge.store.list()).find(
      (agent) => agent.identity.name === template.name,
    )!;
    expect(agentDraft(saved)).toEqual(expected);
    expect(shape(saved)).toEqual(shape(blankSaved));
    const folder = join(bridge.root, "agents", saved.id);
    const layout = async (directory: string) =>
      (await fs.readdir(directory, { recursive: true }))
        .map((file) => (file.startsWith("versions/") ? "versions/snapshot.json" : file))
        .sort();
    expect(await layout(folder)).toEqual(await layout(join(bridge.root, "agents", blankSaved.id)));
    for (const file of files.filter((file) => file.endsWith(".json"))) {
      expect(shape(await readJson(bridge.root, saved.id, file))).toEqual(
        shape(await readJson(bridge.root, blankSaved.id, file)),
      );
    }
    expect(await fs.readFile(join(folder, "harness.md"), "utf8")).toBe(
      harnessToConfig(template.harness),
    );
    expect(bridge.keychain.set).not.toHaveBeenCalled();
  },
);

it("keeps prefilled fields editable without changing the preset", async () => {
  const user = openPicker();
  await user.click(button(S.agentTemplates.codeReview.name));
  const expected = createAgentTemplateDraft("codeReview");
  await user.clear(textbox(S.identity.name));
  await user.type(textbox(S.identity.name), "My review agent");
  await user.clear(roleInput());
  await user.type(roleInput(), "Review tests");
  await user.click(screen.getByRole("radio", { name: S.identity.colors.blue }));
  expected.identity = {
    ...expected.identity,
    name: "My review agent",
    role: "Review tests",
    color: "blue",
  };
  for (const block of HARNESS_BLOCKS) {
    expected.harness[block] = `Edited ${block}`;
    fireEvent.change(textbox(S.harness.blocks[block]), {
      target: { value: expected.harness[block] },
    });
  }
  await pickBackend(user, "claude");
  await user.selectOptions(select(S.backend.model), BACKENDS.claude.models[1].id);
  expected.backend = { id: "claude", model: BACKENDS.claude.models[1].id, authMethod: "cli" };
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: expected.identity.name, level: 1 });
  expect(bridge.save).toHaveBeenCalledExactlyOnceWith(expected, undefined);
  expect(createAgentTemplateDraft("codeReview").harness).toEqual(
    S.agentTemplates.codeReview.harness,
  );
}, 30_000);

it.each([text.blank, ...AGENT_TEMPLATES.map(({ name }) => name)])(
  "changes an unchanged %s draft without a prompt",
  async (name) => {
    const user = openPicker();
    await user.click(button(name));
    await user.click(button(text.change));
    expect(screen.getByRole("heading", { name: text.title })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button(name));
    await user.click(screen.getByRole("link", { name: S.nav.projects }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(S.home.noProjects)).toBeTruthy();
  },
);

it.each([text.blank, ...AGENT_TEMPLATES.map(({ name }) => name)])(
  "leaves an unchanged %s builder draft without a prompt",
  async (name) => {
    const user = openPicker();
    await user.click(button(name));
    expect(screen.getByRole("heading", { name: S.builder.title })).toBeTruthy();
    await user.click(screen.getByRole("link", { name: S.nav.projects }));
    expect(await screen.findByText(S.home.noProjects)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

it.each([text.blank, ...AGENT_TEMPLATES.map(({ name }) => name)])(
  "prompts before leaving an edited %s builder draft",
  async (name) => {
    const user = openPicker();
    await user.click(button(name));
    await user.type(textbox(S.identity.name), " edited");
    await user.click(screen.getByRole("link", { name: S.nav.projects }));
    expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
    expect(screen.queryByText(S.home.noProjects)).toBeNull();
  },
);

it("keeps edits when declined and discards them only when changing templates is confirmed", async () => {
  const user = openPicker();
  await user.click(button(S.agentTemplates.research.name));
  await user.type(textbox(S.identity.name), " edited");
  await user.click(button(text.change));
  let dialog = within(screen.getByRole("dialog", { name: text.changeTitle }));
  expect(dialog.getByText(text.changeDescription)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: S.builder.stay }));
  expect(textbox(S.identity.name).value).toBe(S.agentTemplates.research.name + " edited");
  expect(document.activeElement).toBe(button(text.change));
  await user.click(button(text.change));
  await user.keyboard("{Escape}");
  expect(textbox(S.identity.name).value).toBe(S.agentTemplates.research.name + " edited");
  await user.click(button(text.change));
  dialog = within(screen.getByRole("dialog", { name: text.changeTitle }));
  await user.click(dialog.getByRole("button", { name: text.confirm }));
  expect(screen.getByRole("heading", { name: text.title })).toBeTruthy();
  expect(document.activeElement).toBe(button(S.agentTemplates.research.name));
  await user.click(button(S.agentTemplates.meetings.name));
  expect(textbox(S.identity.name).value).toBe(S.agentTemplates.meetings.name);
  await user.click(button(text.change));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(button(S.agentTemplates.research.name));
  expect(textbox(S.identity.name).value).toBe(S.agentTemplates.research.name);
  expect(bridge.save).not.toHaveBeenCalled();
});

it.each(["invalid", "formatting"])(
  "confirms when only %s raw harness edits differ from the picked draft",
  async (kind) => {
    const user = openPicker();
    await user.click(button(S.agentTemplates.email.name));
    await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
    const value =
      kind === "invalid" ? "Unfinished instructions" : "\n" + textbox(S.harness.rawLabel).value;
    fireEvent.change(textbox(S.harness.rawLabel), { target: { value } });
    await user.click(button(text.change));
    const dialog = within(screen.getByRole("dialog", { name: text.changeTitle }));
    await user.click(dialog.getByRole("button", { name: S.builder.stay }));
    expect(textbox(S.harness.rawLabel).value).toBe(value);
    if (kind === "formatting") {
      await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
      for (const block of HARNESS_BLOCKS)
        expect(textbox(S.harness.blocks[block]).value).toBe(S.agentTemplates.email.harness[block]);
    }
    await user.click(button(text.change));
    await user.click(button(text.confirm));
    await user.click(button(text.blank));
    expect(screen.queryByRole("textbox", { name: S.harness.rawLabel })).toBeNull();
    expect(textbox(S.harness.blocks.does).value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("stops prompting when edits are restored to the picked values", async () => {
  const user = openPicker();
  await user.click(button(S.agentTemplates.documents.name));
  await user.type(textbox(S.identity.name), "X");
  await user.keyboard("{Backspace}");
  await user.click(button(text.change));
  expect(screen.getByRole("heading", { name: text.title })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("clears backend and API key edits when choosing another template", async () => {
  const user = openPicker();
  await user.click(button(S.agentTemplates.research.name));
  await pickBackend(user, "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "fixture-only-key");
  await user.click(button(text.change));
  await user.click(button(S.builder.stay));
  expect((screen.getByLabelText(S.backend.apiKey) as HTMLInputElement).value).toBe(
    "fixture-only-key",
  );
  await user.click(button(text.change));
  await user.click(button(text.confirm));
  await user.click(button(S.agentTemplates.email.name));
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: S.agentTemplates.email.name, level: 1 });
  expect(bridge.save).toHaveBeenCalledExactlyOnceWith(createAgentTemplateDraft("email"), undefined);
  expect(bridge.keychain.set).not.toHaveBeenCalled();
});

it("disables Change template while the agent is saving", async () => {
  const user = openPicker();
  await user.click(button(S.agentTemplates.documents.name));
  const paused = deferred();
  const save = bridge.save.getMockImplementation()!;
  bridge.save.mockImplementationOnce(async (...args) => {
    await paused.promise;
    return save(...args);
  });
  await user.click(button(S.builder.save));
  expect(button(text.change).disabled).toBe(true);
  await user.click(button(text.change));
  expect(screen.queryByRole("heading", { name: text.title })).toBeNull();
  await act(async () => {
    paused.resolve();
  });
  await screen.findByRole("heading", { name: S.agentTemplates.documents.name, level: 1 });
});

it("Cancel exits the picker without saving", async () => {
  const user = openPicker();
  await user.click(button(S.builder.cancel));
  expect(location.hash).toBe("#/agents");
  expect(screen.getByText(S.home.noAgents)).toBeTruthy();
  expect(bridge.save).not.toHaveBeenCalled();
});

it("the edit route opens the saved agent directly without template controls or hints", async () => {
  const draft = createAgentTemplateDraft("email");
  const saved = await bridge.store.save(draft);
  history.replaceState(null, "", agentPath(saved.id, true));
  render(createElement(App));
  await screen.findByRole("heading", { name: S.common.editAgent });
  expect(textbox(S.identity.name).value).toBe(draft.identity.name);
  expect(screen.queryByRole("heading", { name: text.title })).toBeNull();
  expect(screen.queryByRole("button", { name: text.change })).toBeNull();
  expect(
    screen.queryByText(
      text.startedHint(S.agentTemplates.email.name, S.agentTemplates.email.contextFileTypes),
    ),
  ).toBeNull();
});
