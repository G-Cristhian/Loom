// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_AGENT_ROUTE } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import { HARNESS_BLOCKS, MEMORY_CATEGORIES } from "../src/agents/agent-data.js";
import type { SavedAgent } from "../src/agents/agent.js";
import { harnessToConfig } from "../src/agents/harness-config.js";
import { resizeObservers } from "./setup.js";
import { KeychainError } from "../src/keychain.js";
import { agentInput, deferred, files, readJson, savedAgent, identity } from "./agent-fixtures.js";
import {
  attachedNames,
  GREETING,
  installFakeBridge,
  navLink,
  openFromList,
  openProfile,
  select,
  textbox,
  pickBackend,
  roleInput,
} from "./fake-bridge.js";

let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
let agent: SavedAgent;
const filePath = (file: string) => join(bridge.root, "agents", agent.id, file);
const main = () => within(screen.getByRole("main"));
const profile = () => main().findByRole("heading", { name: agent.identity.name, level: 1 });

beforeEach(async () => {
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
    const style = computedStyle(element);
    if (element.id === "agent-prompt") style.lineHeight = "24px";
    return style;
  });
  bridge = await installFakeBridge([
    savedAgent({
      identity: identity({
        name: "Ada",
        role: "Build interfaces and review changes.",
        color: "violet",
      }),
      backend: { id: "gpt", model: "gpt-4.1-mini" },
      harness: {
        does: "Build interfaces.\nCheck accessibility.",
        always: "Test each change.",
        never: "Expose secrets.",
        communicates: "Use plain language.",
      },
      skills: ["testing", "debug", "review"],
      memory: {
        enabled: false,
        categories: {
          decisions: true,
          corrections: false,
          preferences: true,
          domain: false,
          history: true,
        },
        seed: "A course project.\nKeep the UI small.",
      },
      tools: {
        custom: [],
        github: { enabled: true, permission: "write" },
        canvas: { enabled: true },
        files: { enabled: true, directory: "/workspace/project" },
        web: { enabled: false },
        terminal: { permission: "allowed", allowedCommands: "npm test\nnpm run build" },
      },
      hasApiKey: true,
    }),
  ]);
  agent = (await bridge.store.list())[0];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

async function openEdit() {
  const user = await openProfile(agent.identity.name);
  await user.click(main().getByRole("link", { name: S.common.editAgent }));
  await main().findByRole("heading", { name: S.common.editAgent, level: 1 });
  return user;
}
async function chooseDelete(user: ReturnType<typeof userEvent.setup>) {
  await user.click(main().getByRole("button", { name: S.library.actions(agent.identity.name) }));
  await user.click(await screen.findByRole("menuitem", { name: S.common.deleteAgent }));
}
async function fileSnapshot() {
  return Promise.all(
    files.map(async (file) => ({
      content: await fs.readFile(filePath(file), "utf8"),
      mtime: (await fs.stat(filePath(file))).mtimeMs,
    })),
  );
}

it("links the whole library card to its profile, with a color, role and model label", async () => {
  const user = userEvent.setup();
  history.replaceState(null, "", "#/agents");
  render(createElement(App));
  const card = await screen.findByRole("link", {
    name: `${agent.identity.name} ${agent.identity.role} ${S.backend.models.gpt41mini}`,
  });
  expect(card.getAttribute("href")).toBe("#/agents/ada");
  expect(within(card).getByRole("heading", { name: "Ada" })).toBeTruthy();
  expect(within(card).getByText(agent.identity.role).classList.contains("line-clamp-2")).toBe(true);
  expect(within(card).getByText(S.backend.models.gpt41mini)).toBeTruthy();
  expect(card.querySelector(".agent-icon")?.getAttribute("data-color")).toBe("violet");
  expect(within(card).queryByRole("button")).toBeNull();
  await user.click(card);
  await profile();
  expect(location.hash).toBe("#/agents/ada");
  expect(navLink(S.nav.agents).getAttribute("aria-current")).toBe("page");
  await user.click(main().getByRole("link", { name: S.common.editAgent }));
  expect(navLink(S.nav.agents).getAttribute("aria-current")).toBe("page");
});

it("shows the complete profile, read-only memory states, ordered skills, permissions, date and folder", async () => {
  await openProfile(agent.identity.name);
  const breadcrumb = within(main().getByRole("navigation", { name: S.profile.breadcrumb }));
  expect(breadcrumb.getByRole("link", { name: S.profile.agents }).getAttribute("href")).toBe(
    "#/agents",
  );
  expect(breadcrumb.getByText("Ada")).toBeTruthy();
  expect(main().getByText(S.backend.models.gpt41mini)).toBeTruthy();
  expect(main().getByText(agent.identity.role)).toBeTruthy();
  expect(main().getByLabelText(S.profile.folder).textContent).toBe(
    join(bridge.root, "agents", agent.id),
  );
  const time = screen.getByRole("main").querySelector("time")!;
  expect(time.dateTime).toBe(agent.updatedAt);
  expect(time.textContent).toBe(
    new Date(agent.updatedAt).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  );
  const titles = [
    S.builder.sections.harness,
    S.builder.sections.memory,
    S.contextFiles.title,
    S.knowledgeBase.title,
    S.builder.sections.skills,
    S.builder.sections.tools,
    S.profile.assignedTo,
    S.nav.teams,
    S.nav.sessions,
  ];
  expect(
    main()
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual(titles);
  expect(await main().findByText(S.agents.versions.count(1))).toBeTruthy();
  for (const title of titles) {
    expect(main().getByRole("region", { name: title })).toBeTruthy();
  }
  const memory = within(main().getByRole("region", { name: S.builder.sections.memory }));
  for (const key of MEMORY_CATEGORIES) {
    const control = memory.getByRole("checkbox", {
      name: S.memory.categories[key],
    }) as HTMLButtonElement;
    expect(control.disabled).toBe(true);
    expect(control.getAttribute("aria-checked")).toBe(String(agent.memory.categories[key]));
  }
  expect(memory.getByText(agent.memory.seed.replaceAll("\n", " "))).toBeTruthy();
  const skills = within(main().getByRole("region", { name: S.builder.sections.skills }));
  expect(skills.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
    agent.skills.map((skill) => S.skills.names[skill]),
  );
  const tools = within(main().getByRole("region", { name: S.builder.sections.tools }));
  for (const [name, permission] of [
    [S.tools.names.github, S.tools.permissions.write],
    [S.tools.names.canvas, S.tools.permissions.read],
    [S.tools.names.files, S.tools.permissions.write],
    [S.tools.names.web, S.tools.permissions.none],
    [S.tools.names.terminal, S.tools.permissions.allowed],
  ]) {
    const row = within(tools.getByText(name).closest("li")!);
    expect(row.getByText(permission).getAttribute("data-slot")).toBe("badge");
    expect(!!row.queryByText(S.tools.inactive)).toBe(name !== S.tools.names.terminal);
  }
  expect(tools.getByText(agent.tools.files.directory)).toBeTruthy();
  expect(tools.getByText("npm test npm run build")).toBeTruthy();
  expect(main().getByText(S.profile.assignmentNote)).toBeTruthy();
  expect(main().getByRole("link", { name: S.common.editAgent }).getAttribute("data-variant")).toBe(
    "default",
  );
});

it("expands and collapses a clipped prompt inline and remeasures when its width changes", async () => {
  let height = 300;
  const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.id === "agent-prompt" ? height : 0;
  });
  const user = await openProfile(agent.identity.name);
  const button = main().getByRole("button", { name: S.profile.showPrompt });
  const prompt = document.getElementById(button.getAttribute("aria-controls")!)!;
  expect(
    within(prompt)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => [heading.textContent, heading.nextElementSibling?.textContent]),
  ).toEqual(HARNESS_BLOCKS.map((key) => [S.harness.blocks[key], agent.harness[key]]));
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(prompt.hasAttribute("data-clipped")).toBe(true);
  await user.click(button);
  expect(
    main().getByRole("button", { name: S.profile.hidePrompt }).getAttribute("aria-expanded"),
  ).toBe("true");
  expect(prompt.hasAttribute("data-clipped")).toBe(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(prompt.hasAttribute("data-clipped")).toBe(true);
  height = 48;
  act(() => resizeObservers.get(prompt)!());
  expect(main().queryByRole("button", { name: S.profile.showPrompt })).toBeNull();
  height = 300;
  act(() => resizeObservers.get(prompt)!());
  expect(main().getByRole("button", { name: S.profile.showPrompt })).toBeTruthy();
  cleanup();
  expect(disconnect).toHaveBeenCalled();
});

it("hides expansion for short prompts and shows only written harness parts and the empty skills note", async () => {
  await bridge.store.save({
    ...agentInput(agent),
    harness: { does: "Hello.", always: "", never: "", communicates: "" },
    skills: [],
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(48);
  await openProfile(agent.identity.name);
  expect(main().queryByRole("button", { name: S.profile.showPrompt })).toBeNull();
  expect(document.getElementById("agent-prompt")?.textContent).toBe(
    S.harness.blocks.does + "Hello.",
  );
  expect(main().getByText(S.skills.empty)).toBeTruthy();
  cleanup();
  await bridge.store.save({
    ...agentInput(agent),
    harness: { does: "", always: "", never: "", communicates: "" },
  });
  render(createElement(App));
  await profile();
  expect(document.getElementById("agent-prompt")).toBeNull();
  expect(main().getByText(S.profile.noHarness)).toBeTruthy();
});

it.each(["read", "off", "full"] as const)(
  "shows alternate tool permissions: %s",
  async (permission) => {
    await bridge.store.save({
      ...agentInput(agent),
      tools: {
        ...agent.tools,
        github: { enabled: permission !== "off", permission: "read" },
        canvas: { enabled: false },
        files: { enabled: false, directory: "" },
        web: { enabled: true },
        terminal: { permission: permission === "full" ? "full" : "none", allowedCommands: "" },
      },
    });
    await openProfile(agent.identity.name);
    const rows = within(
      main().getByRole("region", { name: S.builder.sections.tools }),
    ).getAllByRole("listitem");
    expect(
      within(rows[0]).getByText(
        permission === "off" ? S.tools.permissions.none : S.tools.permissions.read,
      ),
    ).toBeTruthy();
    expect(within(rows[1]).getByText(S.tools.permissions.none)).toBeTruthy();
    expect(within(rows[2]).getByText(S.tools.permissions.none)).toBeTruthy();
    expect(within(rows[3]).getByText(S.tools.permissions.read)).toBeTruthy();
    expect(
      within(rows[4]).getByText(
        permission === "full" ? S.tools.permissions.full : S.tools.permissions.none,
      ),
    ).toBeTruthy();
  },
);

it("loads saved values into every section of the single-page edit form, with an empty key field", async () => {
  await openEdit();
  expect(location.hash).toBe("#/agents/ada/edit");
  expect(
    main()
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual([
    S.builder.sections.identity,
    S.builder.sections.harness,
    S.builder.sections.memory,
    S.builder.sections.skills,
    S.builder.sections.tools,
    S.builder.sections.helpers,
    S.builder.sections.guardrails,
    S.identity.appearance,
  ]);
  expect(main().queryByRole("tablist")).toBeNull();
  expect(main().queryByRole("heading", { name: S.builder.sections.preview })).toBeNull();
  expect(textbox(S.identity.name).value).toBe(agent.identity.name);
  expect(roleInput().value).toBe(agent.identity.role);
  expect(
    screen.getByRole("radio", { name: S.identity.colors.violet }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(select(S.backend.model).value).toBe(agent.backend.model);
  expect((screen.getByLabelText(S.backend.apiKey) as HTMLInputElement).value).toBe("");
  expect(main().getByText(S.backend.savedApiKeyHint)).toBeTruthy();
  expect(bridge.keychain.get).not.toHaveBeenCalled();
  for (const key of HARNESS_BLOCKS)
    expect(textbox(S.harness.blocks[key]).value).toBe(agent.harness[key]);
  expect(attachedNames()).toEqual(agent.skills.map((skill) => S.skills.names[skill]));
  for (const key of MEMORY_CATEGORIES)
    expect(
      screen.getByRole("checkbox", { name: S.memory.categories[key] }).getAttribute("aria-checked"),
    ).toBe(String(agent.memory.categories[key]));
  expect(textbox(S.memory.seed).value).toBe(agent.memory.seed);
  for (const key of ["github", "canvas", "files", "web"] as const)
    expect(
      screen.getByRole("checkbox", { name: S.tools.names[key] }).getAttribute("aria-checked"),
    ).toBe(String(agent.tools[key].enabled));
  expect(select(S.tools.githubPermission).value).toBe("write");
  expect(textbox(S.tools.directory).value).toBe(agent.tools.files.directory);
  expect(select(S.tools.terminalPermission).value).toBe("allowed");
  expect(textbox(S.tools.allowedCommands).value).toBe(agent.tools.terminal.allowedCommands);
});

it("saves all edited sections into the same folder after a rename, preserves the key, and returns to the updated profile", async () => {
  const user = await openEdit();
  fireEvent.change(textbox(S.identity.name), { target: { value: "  Grace  " } });
  fireEvent.change(roleInput(), { target: { value: "  Reviews software.  " } });
  await user.click(screen.getByRole("radio", { name: S.identity.colors.green }));
  fireEvent.change(textbox(S.tools.allowedCommands), { target: { value: "npm run typecheck" } });
  await pickBackend(user, "codex");
  await user.selectOptions(select(S.backend.model), "gpt-6-astra");
  const harness = {
    does: "Review software.",
    always: "Run tests.",
    never: "Guess.",
    communicates: "Be clear.",
  };
  for (const key of HARNESS_BLOCKS)
    fireEvent.change(textbox(S.harness.blocks[key]), { target: { value: harness[key] } });
  const attached = within(main().getByRole("region", { name: S.skills.attached }));
  await user.click(
    within(attached.getByText(S.skills.names.debug).closest("li")!).getByRole("button", {
      name: S.skills.up,
    }),
  );
  await user.click(screen.getByRole("checkbox", { name: S.memory.categories.corrections }));
  fireEvent.change(textbox(S.memory.seed), { target: { value: "Updated context." } });
  await user.selectOptions(select(S.tools.githubPermission), "read");
  await user.click(screen.getByRole("checkbox", { name: S.tools.names.canvas }));
  await user.click(screen.getByRole("checkbox", { name: S.tools.names.web }));
  const directory = join(bridge.root, "workspace");
  fireEvent.change(textbox(S.tools.directory), { target: { value: directory } });
  expect(screen.queryByRole("textbox", { name: S.tools.allowedCommands })).toBeNull();
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Grace", level: 1 });
  expect(main().queryByText("npm run typecheck")).toBeNull();
  expect(location.hash).toBe("#/agents/ada");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await fs.readdir(join(bridge.root, "agents"))).toEqual(["ada"]);
  expect(await readJson(bridge.root, agent.id, "identity.json")).toEqual({
    ...agent.identity,
    name: "Grace",
    role: "Reviews software.",
    color: "green",
    createdAt: agent.createdAt,
  });
  expect(await readJson(bridge.root, agent.id, "backend.json")).toEqual({
    id: "codex",
    model: "gpt-6-astra",
    authMethod: "cli",
    apiKey: "keychain",
  });
  expect(await fs.readFile(filePath("harness.md"), "utf8")).toBe(harnessToConfig(harness));
  expect(await readJson(bridge.root, agent.id, "skills.json")).toEqual([
    "debug",
    "testing",
    "review",
  ]);
  expect(await readJson(bridge.root, agent.id, "memory/config.json")).toEqual({
    enabled: false,
    categories: { ...agent.memory.categories, corrections: true },
    seed: "Updated context.",
  });
  expect(await readJson(bridge.root, agent.id, "tools.json")).toEqual({
    custom: [],
    github: { enabled: true, permission: "read" },
    canvas: { enabled: false },
    files: { enabled: true, directory },
    web: { enabled: true },
    terminal: { permission: "allowed", allowedCommands: "npm run typecheck" },
  });
  expect(bridge.keychain.set).toHaveBeenCalledTimes(1);
  expect(await bridge.keychain.get(agent.id)).toBe("saved-test-key");
  expect(bridge.save).toHaveBeenCalledTimes(1);
  expect(bridge.save.mock.calls[0][0]).not.toHaveProperty("updatedAt");
  expect(bridge.save.mock.calls[0][0]).not.toHaveProperty("folder");
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(main().getByText(S.backend.models.astra6)).toBeTruthy();
  expect(navLink(S.nav.agents).getAttribute("aria-current")).toBe("page");
  const updated = (await bridge.store.list())[0];
  expect(main().getByLabelText(S.profile.folder).textContent).toBe(updated.folder);
  const result = await bridge.save.mock.results[0].value;
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(screen.getByRole("main").querySelector("time")?.dateTime).toBe(result.value.updatedAt);
});

it("cancels edits without writing files or keys and reopens the original saved values", async () => {
  const before = await fileSnapshot();
  const user = await openEdit();
  fireEvent.change(textbox(S.identity.name), { target: { value: "Discard this name" } });
  fireEvent.change(textbox(S.harness.blocks.does), {
    target: { value: "Discard these instructions." },
  });
  await user.type(screen.getByLabelText(S.backend.apiKey), "discard-this-key");
  await user.click(main().getByRole("button", { name: S.builder.cancel }));
  await profile();
  expect(location.hash).toBe("#/agents/ada");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.save).not.toHaveBeenCalled();
  expect(bridge.keychain.set).toHaveBeenCalledTimes(1);
  expect(await fileSnapshot()).toEqual(before);
  expect(await bridge.store.list()).toEqual([agent]);
  expect(main().queryByText("Discard this name")).toBeNull();
  await user.click(main().getByRole("link", { name: S.common.editAgent }));
  expect(textbox(S.identity.name).value).toBe(agent.identity.name);
  expect(textbox(S.harness.blocks.does).value).toBe(agent.harness.does);
}, 30_000);

it.each([
  {
    name: "field",
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(textbox(S.identity.name), " edited");
    },
    check: () => expect(textbox(S.identity.name).value).toBe("Ada edited"),
  },
  {
    name: "key",
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(screen.getByLabelText(S.backend.apiKey), "new-test-key");
    },
    check: () =>
      expect((screen.getByLabelText(S.backend.apiKey) as HTMLInputElement).value).toBe(
        "new-test-key",
      ),
  },
  {
    name: "raw",
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
      fireEvent.change(textbox(S.harness.rawLabel), { target: { value: "Invalid raw config" } });
    },
    check: () => expect(textbox(S.harness.rawLabel).value).toBe("Invalid raw config"),
  },
])(
  "prompts only for changes when leaving an edit with a changed $name",
  async ({ change, check }) => {
    const before = await fileSnapshot();
    const user = await openEdit();
    await change(user);
    await user.click(screen.getByRole("link", { name: S.nav.sessions }));
    let dialog = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    await user.click(within(dialog).getByRole("button", { name: S.builder.stay }));
    expect(location.hash).toBe("#/agents/ada/edit");
    expect(main().getByRole("heading", { name: S.common.editAgent, level: 1 })).toBeTruthy();
    check();
    act(() => {
      location.hash = "#/files";
    });
    dialog = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    await user.click(within(dialog).getByRole("button", { name: "Discard changes" }));
    expect(location.hash).toBe("#/files");
    expect(await main().findByText(S.templates.emptyAdd)).toBeTruthy();
    expect(await fileSnapshot()).toEqual(before);
    expect(bridge.save).not.toHaveBeenCalled();
  },
);

it("leaves clean edits and reverted edits without an unsaved changes prompt", async () => {
  const user = await openEdit();
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  await user.click(screen.getByRole("link", { name: S.nav.projects }));
  await main().findByText(S.home.noProjects);
  expect(screen.queryByRole("dialog")).toBeNull();
  await openFromList(user, S.nav.agents, "Ada");
  await profile();
  await user.click(main().getByRole("link", { name: S.common.editAgent }));
  fireEvent.change(textbox(S.identity.name), { target: { value: "Changed" } });
  fireEvent.change(textbox(S.identity.name), { target: { value: agent.identity.name } });
  await user.click(screen.getByRole("link", { name: S.nav.settings }));
  await main().findByText(S.settings.geminiKey.hint);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("focuses a missing name or file directory and prevents saving invalid raw config", async () => {
  const user = await openEdit();
  await user.clear(textbox(S.identity.name));
  await user.click(main().getByRole("button", { name: S.edit.save }));
  expect(document.activeElement).toBe(textbox(S.identity.name));
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.instances.at(-1)).toBe(
    main().getByRole("region", { name: S.builder.sections.identity }),
  );
  expect(main().getByRole("alert").textContent).toBe(S.identity.nameError);
  await user.type(textbox(S.identity.name), "Ada");
  await user.clear(textbox(S.tools.directory));
  await user.click(main().getByRole("button", { name: S.edit.save }));
  expect(document.activeElement).toBe(textbox(S.tools.directory));
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.instances.at(-1)).toBe(
    main().getByRole("region", { name: S.builder.sections.tools }),
  );
  expect(main().getByRole("alert").textContent).toBe(S.tools.directoryError);
  await user.type(textbox(S.tools.directory), "/workspace/project");
  await user.click(screen.getByRole("checkbox", { name: S.harness.raw }));
  fireEvent.change(textbox(S.harness.rawLabel), { target: { value: "Invalid raw config" } });
  await user.click(main().getByRole("button", { name: S.edit.save }));
  const harnessSection = main().getByRole("region", { name: S.builder.sections.harness });
  expect(within(harnessSection).getByRole("alert").textContent).toBe(S.harness.rawError);
  const header = main().getByRole("button", { name: S.edit.save }).closest("header")!;
  expect(within(header).getByRole("alert").textContent).toBe(S.harness.rawError);
  expect(document.activeElement).toBe(harnessSection);
  expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
  expect(vi.mocked(Element.prototype.scrollIntoView).mock.instances.at(-1)).toBe(harnessSection);
  expect(textbox(S.harness.rawLabel).value).toBe("Invalid raw config");
  expect(bridge.save).not.toHaveBeenCalled();
  expect(await bridge.store.list()).toEqual([agent]);
});

it.each(["storage", "keychain"])(
  "keeps edits and shows the existing %s error, then allows retry",
  async (failure) => {
    const before = await fileSnapshot();
    const user = await openEdit();
    await user.type(roleInput(), " Updated.");
    if (failure === "keychain") {
      await user.type(screen.getByLabelText(S.backend.apiKey), "replacement-test-key");
      bridge.keychain.set.mockRejectedValueOnce(new KeychainError());
    } else vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("private path"));
    await user.click(main().getByRole("button", { name: S.edit.save }));
    expect((await main().findByRole("alert")).textContent).toBe(
      failure === "keychain" ? S.builder.keychainError : S.builder.saveError,
    );
    expect(location.hash).toBe("#/agents/ada/edit");
    expect(roleInput().value).toBe(agent.identity.role + " Updated.");
    expect(await fileSnapshot()).toEqual(before);
    await user.click(main().getByRole("button", { name: S.edit.save }));
    await profile();
    expect(location.hash).toBe("#/agents/ada");
    expect(main().getByText(agent.identity.role + " Updated.")).toBeTruthy();
    if (failure === "keychain")
      expect(await bridge.keychain.get(agent.id)).toBe("replacement-test-key");
  },
);

it("disables duplicate saves and does not close a newer form when an older edit finishes", async () => {
  const user = await openEdit();
  await user.type(roleInput(), " Updated.");
  const paused = deferred();
  const save = bridge.save.getMockImplementation()!;
  bridge.save.mockImplementationOnce(async (...args) => {
    await paused.promise;
    return save(...args);
  });
  const button = main().getByRole("button", { name: S.edit.save }) as HTMLButtonElement;
  await user.click(button);
  expect(button.disabled).toBe(true);
  expect(
    (main().getByRole("button", { name: S.builder.cancel }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await user.click(button);
  expect(bridge.save).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  await user.click(main().getByRole("link", { name: S.home.newAgent }));
  await user.click(screen.getByRole("button", { name: S.builder.templatePicker.blank }));
  await user.type(textbox(S.identity.name), "New draft");
  await act(async () => {
    paused.resolve();
  });
  await waitFor(async () =>
    expect((await bridge.store.list())[0].identity.role).toContain("Updated."),
  );
  expect(location.hash).toBe(NEW_AGENT_ROUTE);
  expect(textbox(S.identity.name).value).toBe("New draft");
});

it("links the agent's teams and its five latest sessions, newest first", async () => {
  await bridge.teamStore.create({
    name: "Builders",
    type: "code",
    members: [{ agentSlug: "ada", roleLabel: "Lead Dev" }],
  });
  await bridge.teamStore.create({ name: "Others", type: "code", members: [] });
  const base = { agentName: "Ada", agentBackend: "claude" as const };
  const ids: string[] = [];
  for (let i = 0; i < 6; i++)
    ids.push(
      (await bridge.sessionStore.create({ ...base, agentId: "ada", text: `Question ${i}` })).id,
    );
  await bridge.sessionStore.create({
    ...base,
    agentId: "grace",
    agentName: "Grace",
    text: "Not Ada",
  });
  const listed = await bridge.sessionStore.list();
  bridge.sessions.list.mockResolvedValue({
    ok: true,
    value: listed.map((item) => ({
      ...item,
      updatedAt: `2026-01-0${ids.indexOf(item.id) + 2}T12:00:00.000Z`,
    })),
  });
  history.replaceState(null, "", "#/agents/ada");
  render(createElement(App));
  await profile();
  const teams = within(main().getByRole("region", { name: S.nav.teams }));
  expect(
    (await teams.findAllByRole("link")).map((link) => [
      link.textContent,
      link.getAttribute("href"),
    ]),
  ).toEqual([["Builders", "#/teams/builders"]]);
  expect(teams.getByText("Lead Dev")).toBeTruthy();
  const sessions = within(main().getByRole("region", { name: S.nav.sessions }));
  const links = (await sessions.findAllByRole("link")).map((link) => link.getAttribute("href"));
  expect(links).toEqual([
    ...ids
      .slice(1)
      .reverse()
      .map((id) => `#/sessions/${id}`),
    "#/sessions",
  ]);
  expect(main().queryByRole("link", { name: S.sessions.startSession })).toBeNull();
});

it("shows empty hints, then load errors once, for teams and sessions", async () => {
  history.replaceState(null, "", "#/agents/ada");
  const view = render(createElement(App));
  await main().findByText(S.profile.teamsNote);
  await main().findByText(S.profile.noSessions);
  view.unmount();
  bridge.teams.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  bridge.sessions.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  const user = userEvent.setup();
  render(createElement(App));
  await profile();
  await main().findByText(S.sessions.listError);
  expect(main().getAllByText(S.teams.loadError)).toHaveLength(1);
  await user.click(main().getByRole("button", { name: S.common.retry }));
  await main().findByText(S.profile.noSessions);
});

it("confirms deletion on the profile, removes the folder and card, then opens the agent list", async () => {
  const user = await openProfile(agent.identity.name);
  await chooseDelete(user);
  let dialog = await screen.findByRole("dialog", { name: S.library.deleteTitle });
  await user.click(within(dialog).getByRole("button", { name: S.library.keep }));
  expect(await bridge.store.list()).toEqual([agent]);
  expect(bridge.delete).not.toHaveBeenCalled();
  expect(location.hash).toBe("#/agents/ada");
  await chooseDelete(user);
  dialog = await screen.findByRole("dialog", { name: S.library.deleteTitle });
  await user.click(within(dialog).getByRole("button", { name: S.library.delete }));
  await screen.findByText(S.home.noAgents);
  expect(location.hash).toBe("#/agents");
  expect(screen.queryByRole("link", { name: /Ada/ })).toBeNull();
  expect(await fs.readdir(join(bridge.root, "agents"))).toEqual([]);
  expect(bridge.keychain.delete).toHaveBeenCalledWith(agent.id);
  expect(bridge.delete).toHaveBeenCalledExactlyOnceWith(agent.id);
  expect(bridge.list).toHaveBeenCalledOnce();
});

it("keeps the profile and folder when delete fails, shows the safe error, and allows retry", async () => {
  const user = await openProfile(agent.identity.name);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await chooseDelete(user);
  const dialog = await screen.findByRole("dialog", { name: S.library.deleteTitle });
  await user.click(within(dialog).getByRole("button", { name: S.library.delete }));
  expect((await within(dialog).findByRole("alert")).textContent).toBe(S.library.deleteError);
  expect(location.hash).toBe("#/agents/ada");
  expect(await bridge.store.list()).toEqual([agent]);
  await user.click(within(dialog).getByRole("button", { name: S.library.delete }));
  await screen.findByText(S.home.noAgents);
  expect(bridge.list).toHaveBeenCalledOnce();
  expect(await fs.readdir(join(bridge.root, "agents"))).toEqual([]);
});

it.each([
  ["files", S.templates.title, S.templates.emptyAdd],
  ["settings", S.settings.title, S.settings.geminiKey.hint],
] as const)("opens the %s screen from the shell", async (key, title, content) => {
  const user = await openProfile(agent.identity.name);
  await user.click(screen.getByRole("link", { name: S.nav[key] }));
  await main().findByRole("heading", { name: title });
  expect(location.hash).toBe(`#/${key}`);
  expect(await main().findByText(content)).toBeTruthy();
  expect(navLink(S.nav.agents).getAttribute("aria-current")).toBeNull();
});

it.each(["#/agents/ada", "#/agents/ada/edit"])(
  "waits for storage before rendering a direct link: %s",
  async (route) => {
    history.replaceState(null, "", route);
    const paused = deferred();
    const list = bridge.list.getMockImplementation()!;
    bridge.list.mockImplementationOnce(async () => {
      await paused.promise;
      return list();
    });
    render(createElement(App));
    expect(main().getByText(S.profile.loading)).toBeTruthy();
    expect(main().queryByText(S.profile.notFound)).toBeNull();
    await act(async () => paused.resolve());
    if (route.endsWith("/edit"))
      expect(
        ((await screen.findByRole("textbox", { name: S.identity.name })) as HTMLInputElement).value,
      ).toBe("Ada");
    else await profile();
  },
);

it.each(["#/agents/missing", "#/agents/missing/edit"])(
  "shows an unknown agent with a way home: %s",
  async (route) => {
    history.replaceState(null, "", route);
    const user = userEvent.setup();
    render(createElement(App));
    await main().findByText(S.profile.notFound);
    expect(main().queryByRole("link", { name: S.common.editAgent })).toBeNull();
    await user.click(main().getByRole("link", { name: S.common.home }));
    await screen.findByRole("heading", { name: GREETING, level: 1 });
    expect(location.hash).toBe("#/");
  },
);

it("waits for confirmed deletion to finish before removing the card", async () => {
  const paused = deferred();
  const remove = bridge.delete.getMockImplementation()!;
  bridge.delete.mockImplementationOnce(async (id) => {
    await paused.promise;
    return remove(id);
  });
  const user = await openProfile(agent.identity.name);
  await chooseDelete(user);
  const dialog = await screen.findByRole("dialog", { name: S.library.deleteTitle });
  const confirm = within(dialog).getByRole("button", {
    name: S.library.delete,
  }) as HTMLButtonElement;
  await user.click(confirm);
  expect(confirm.disabled).toBe(true);
  expect(screen.getByRole("heading", { name: "Ada", level: 1, hidden: true })).toBeTruthy();
  expect(bridge.list).toHaveBeenCalledOnce();
  await user.click(confirm);
  expect(bridge.delete).toHaveBeenCalledOnce();
  await act(async () => {
    paused.resolve();
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("heading", { name: "Ada" })).toBeNull();
});

it("opens Sessions from the sidebar with its empty state", async () => {
  const user = await openProfile(agent.identity.name);
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  expect(await main().findByText(S.sessions.empty)).toBeTruthy();
  expect(location.hash).toBe("#/sessions");
  expect(navLink(S.nav.agents).getAttribute("aria-current")).toBeNull();
});
