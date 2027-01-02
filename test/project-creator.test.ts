// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { NEW_PROJECT_ROUTE } from "../ui/src/lib/hash-router";
import { S } from "../src/strings.js";
import type { SavedProject } from "../src/projects/project.js";
import { ITEM_TYPE_IDS } from "../src/item-types.js";
import type { StorageResult } from "../src/storage-result.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { chooseCreate, installFakeBridge, navLink, select, textbox } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  document.documentElement.removeAttribute("data-theme");
});

async function openCreator() {
  const bridge = await installFakeBridge();
  const user = userEvent.setup();
  render(createElement(App));
  await chooseCreate(user, S.home.newProject);
  return { user, bridge };
}

it.each(["#/", "#/projects"])(
  "opens the creator from %s with only the five-option type picker",
  async (route) => {
    history.replaceState(null, "", route);
    const { user, bridge } = await openCreator();
    expect(location.hash).toBe(NEW_PROJECT_ROUTE);
    expect(screen.getByRole("heading", { name: S.home.newProject })).toBeTruthy();
    const group = within(screen.getByRole("radiogroup", { name: S.projects.type }));
    expect(group.getAllByRole("radio")).toHaveLength(5);
    expect(screen.queryByRole("textbox")).toBeNull();
    const first = group.getByRole("radio", { name: S.types.code });
    first.focus();
    await user.keyboard(" ");
    expect(first.getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{ArrowRight>}");
    await waitFor(() =>
      expect(
        group.getByRole("radio", { name: S.types.academic }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await user.keyboard("{/ArrowRight}");
    expect(screen.getByLabelText(S.projects.fields.dueDate).getAttribute("type")).toBe("date");
    expect(bridge.projects.create).not.toHaveBeenCalled();
  },
);

it("shows the correct fields for every type and keeps common values when switching", async () => {
  const { user } = await openCreator();
  const expected = {
    code: [
      "Name",
      "Description",
      "Language or framework",
      "GitHub repo URL",
      "Local path",
      "Additional context",
    ],
    academic: [
      "Name",
      "Course name",
      "Institution",
      "Due date",
      "Assignment brief",
      "Canvas URL",
      "Additional context",
    ],
    research: ["Name", "Research question", "Description", "Key sources", "Additional context"],
    writing: ["Name", "Writing type", "Target audience", "Description", "Additional context"],
    other: ["Name", "Description", "Additional context"],
  };
  await user.click(screen.getByRole("radio", { name: S.types.code }));
  await user.type(textbox(S.projects.fields.name), "Shared name");
  await user.type(textbox(S.projects.fields.description), "Shared description");
  await user.type(textbox(S.projects.fields.additionalContext), "Shared context");
  expect(textbox(S.projects.fields.localPath).type).toBe("text");
  expect(textbox(S.projects.fields.repoUrl).type).toBe("text");
  for (const type of ITEM_TYPE_IDS) {
    await user.click(screen.getByRole("radio", { name: S.types[type] }));
    expect(
      [...document.querySelectorAll(".field label")].map((label) => label.textContent),
    ).toEqual(expected[type]);
    expect(textbox(S.projects.fields.name).value).toBe("Shared name");
    expect(textbox(S.projects.fields.additionalContext).value).toBe("Shared context");
    if (type !== "academic")
      expect(textbox(S.projects.fields.description).value).toBe("Shared description");
    if (type === "writing")
      expect(
        [...select(S.projects.fields.writingType).options].map((option) => option.value),
      ).toEqual(["", "docs", "blog", "report", "other"]);
  }
});

it("shows an inline error and focuses the name without calling the bridge", async () => {
  const { user, bridge } = await openCreator();
  await user.click(screen.getByRole("radio", { name: S.types.other }));
  await user.type(textbox(S.projects.fields.name), "   ");
  await user.click(screen.getByRole("button", { name: S.projects.save }));
  expect(screen.getByRole("alert").textContent).toBe(S.projects.nameError);
  const name = textbox(S.projects.fields.name);
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(name);
  expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(
    S.projects.nameError,
  );
  expect(location.hash).toBe(NEW_PROJECT_ROUTE);
  expect(bridge.projects.create).not.toHaveBeenCalled();
  expect(await bridge.projectStore.list()).toEqual([]);
});

it("saves only selected-type fields and opens the project, then shows one dashboard row and one card", async () => {
  const { user, bridge } = await openCreator();
  await user.click(screen.getByRole("radio", { name: S.types.code }));
  await user.type(textbox(S.projects.fields.name), "  First project  ");
  await user.type(textbox(S.projects.fields.framework), "Do not save this");
  await user.type(textbox(S.projects.fields.description), "  Shared brief  ");
  await user.click(screen.getByRole("radio", { name: S.types.writing }));
  await user.selectOptions(select(S.projects.fields.writingType), "blog");
  await user.click(screen.getByRole("button", { name: S.projects.save }));
  await waitFor(() => expect(location.hash).toBe("#/projects/first-project"));
  await screen.findByRole("heading", { name: "First project", level: 1 });
  expect(bridge.projects.create).toHaveBeenCalledExactlyOnceWith({
    type: "writing",
    name: "First project",
    writingType: "blog",
    audience: "",
    description: "Shared brief",
    additionalContext: "",
  });
  await user.click(navLink(S.nav.home));
  const home = within(screen.getByRole("main")).getByRole("region", { name: S.nav.projects });
  expect(within(home).getByRole("link", { name: "First project" })).toBeTruthy();
  expect(within(home).getByText("Writing")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText(S.home.noProjects)).toBeNull();
  expect(await bridge.projectStore.list()).toHaveLength(1);
  await user.click(navLink(S.nav.projects));
  const card = within(
    screen.getByRole("heading", { name: "First project", level: 3 }).closest("li")!,
  );
  expect(card.getByText("Writing")).toBeTruthy();
});

it.each(["storage", "invalid", "keychain", "rejection"] as const)(
  "keeps the form and input on a bridge %s failure, then allows retry",
  async (kind) => {
    const { user, bridge } = await openCreator();
    await user.click(screen.getByRole("radio", { name: S.types.other }));
    await user.type(textbox(S.projects.fields.name), "Keep my draft");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    if (kind === "rejection")
      bridge.projects.create.mockRejectedValueOnce(new Error("Private details"));
    else bridge.projects.create.mockResolvedValueOnce({ ok: false, code: kind });
    await user.click(screen.getByRole("button", { name: S.projects.save }));
    const expected =
      kind === "storage"
        ? S.projects.saveError
        : kind === "invalid"
          ? S.projects.invalidError
          : S.common.error;
    expect((await screen.findByRole("alert")).textContent).toBe(expected);
    if (kind === "keychain" || kind === "rejection")
      expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    else expect(log).not.toHaveBeenCalled();
    expect(textbox(S.projects.fields.name).value).toBe("Keep my draft");
    expect(location.hash).toBe(NEW_PROJECT_ROUTE);
    expect(await bridge.projectStore.list()).toEqual([]);
    await user.click(screen.getByRole("button", { name: S.projects.save }));
    await waitFor(() => expect(location.hash).toBe("#/projects/keep-my-draft"));
    expect(bridge.projects.create).toHaveBeenCalledTimes(2);
  },
);

it("cancels a filled form without saving or showing a prompt", async () => {
  const { user, bridge } = await openCreator();
  await user.click(screen.getByRole("radio", { name: S.types.code }));
  await user.type(textbox(S.projects.fields.name), "Discard me");
  await user.click(screen.getByRole("button", { name: S.builder.cancel }));
  expect(location.hash).toBe("#/projects");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.create).not.toHaveBeenCalled();
  expect(await bridge.projectStore.list()).toEqual([]);
});

it("uses the existing unsaved prompt for sidebar navigation and clears it on discard", async () => {
  const { user, bridge } = await openCreator();
  await user.click(screen.getByRole("radio", { name: S.types.research }));
  await user.type(textbox(S.projects.fields.name), "Unsaved research");
  await user.click(navLink(S.nav.projects));
  expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: S.builder.stay }));
  expect(location.hash).toBe(NEW_PROJECT_ROUTE);
  expect(textbox(S.projects.fields.name).value).toBe("Unsaved research");
  await user.click(navLink(S.nav.projects));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  expect(location.hash).toBe("#/projects");
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.create).not.toHaveBeenCalled();
});

it.each(["type only", "whitespace", "cleared"])(
  "leaves a %s draft without an unsaved prompt",
  async (kind) => {
    const { user, bridge } = await openCreator();
    await user.click(screen.getByRole("radio", { name: S.types.code }));
    if (kind === "whitespace")
      await user.type(textbox(S.projects.fields.description), "  {Enter}  ");
    if (kind === "cleared") {
      await user.type(textbox(S.projects.fields.framework), "TypeScript");
      await user.clear(textbox(S.projects.fields.framework));
    }
    await user.click(screen.getByRole("radio", { name: S.types.other }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(navLink(S.nav.projects));
    expect(location.hash).toBe("#/projects");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.projects.create).not.toHaveBeenCalled();
  },
);

it("prompts after typing an optional field even when switching to a type without it", async () => {
  const { user } = await openCreator();
  await user.click(screen.getByRole("radio", { name: S.types.code }));
  await user.type(textbox(S.projects.fields.framework), "TypeScript");
  await user.click(screen.getByRole("radio", { name: S.types.other }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(navLink(S.nav.projects));
  expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
});

it("lists projects with type badges, linking to their detail pages", async () => {
  const bridge = await installFakeBridge(
    [savedAgent()],
    ITEM_TYPE_IDS.map((type) => ({ type, name: `${type} sample` })),
  );
  history.replaceState(null, "", "#/projects");
  render(createElement(App));
  await screen.findByRole("heading", { name: `${ITEM_TYPE_IDS[0]} sample` });
  const projects = within(
    within(screen.getByRole("main")).getByRole("region", { name: S.nav.projects }),
  );
  for (const type of ITEM_TYPE_IDS) {
    const heading = projects.getByRole("heading", { name: `${type} sample` });
    expect(heading.closest("a")?.getAttribute("href")).toBe(`#/projects/${type}-sample`);
    expect(within(heading.closest("li")!).getByText(S.types[type])).toBeTruthy();
  }
  expect(projects.queryByText(S.home.noProjects)).toBeNull();
  expect(bridge.projects.list).toHaveBeenCalledOnce();
});

it("shows a project load failure while retaining the agent library", async () => {
  const bridge = await installFakeBridge([savedAgent()]);
  bridge.projects.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(App));
  expect((await screen.findByRole("alert")).textContent).toBe(S.projects.loadError);
  await userEvent.setup().click(navLink(S.nav.agents));
  expect(await screen.findByRole("heading", { name: "Ada" })).toBeTruthy();
  expect(bridge.projects.create).not.toHaveBeenCalled();
});

it("retains a newly saved project when the startup list finishes later", async () => {
  const bridge = await installFakeBridge();
  const load = deferred<StorageResult<SavedProject[]>>();
  bridge.projects.list.mockReturnValueOnce(load.promise);
  const user = userEvent.setup();
  history.replaceState(null, "", NEW_PROJECT_ROUTE);
  render(createElement(App));
  await user.click(screen.getByRole("radio", { name: S.types.other }));
  await user.type(textbox(S.projects.fields.name), "Keep the new project");
  await user.click(screen.getByRole("button", { name: S.projects.save }));
  await waitFor(() => expect(location.hash).toBe("#/projects/keep-the-new-project"));
  await act(async () => {
    load.resolve({ ok: true, value: [] });
  });
  await screen.findByRole("heading", { name: "Keep the new project", level: 1 });
  await user.click(navLink(S.nav.projects));
  expect(screen.getAllByRole("heading", { name: "Keep the new project" })).toHaveLength(1);
});

it("blocks duplicate saves and keeps a new draft open when an earlier save finishes", async () => {
  const { user, bridge } = await openCreator();
  const saving = deferred<StorageResult<SavedProject>>();
  bridge.projects.create.mockReturnValueOnce(saving.promise);
  await user.click(screen.getByRole("radio", { name: S.types.other }));
  await user.type(textbox(S.projects.fields.name), "Earlier draft");
  const save = screen.getByRole("button", { name: S.projects.save });
  await user.dblClick(save);
  expect(bridge.projects.create).toHaveBeenCalledOnce();
  expect(save.hasAttribute("disabled")).toBe(true);
  await user.click(navLink(S.nav.projects));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  await user.click(screen.getByRole("link", { name: S.home.newProject }));
  await user.click(screen.getByRole("radio", { name: S.types.code }));
  await user.type(textbox(S.projects.fields.name), "New draft");
  await act(async () => {
    saving.resolve({
      ok: true,
      value: await bridge.projectStore.create({ type: "other", name: "Earlier draft" }),
    });
  });
  expect(location.hash).toBe(NEW_PROJECT_ROUTE);
  expect(textbox(S.projects.fields.name).value).toBe("New draft");
  await user.click(navLink(S.nav.projects));
  await user.click(await screen.findByRole("button", { name: S.builder.discard }));
  expect(await screen.findByRole("heading", { name: "Earlier draft" })).toBeTruthy();
});

it("takes all creator labels and messages from strings.ts", async () => {
  const { user } = await openCreator();
  const wording = new Set<string>();
  function collect(value: unknown) {
    if (typeof value === "string") wording.add(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  }
  collect(S);
  for (const type of ITEM_TYPE_IDS) {
    await user.click(screen.getByRole("radio", { name: S.types[type] }));
    await user.click(screen.getByRole("button", { name: S.projects.save }));
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.textContent?.trim();
      if (text) expect(wording.has(text), text).toBe(true);
    }
    for (const element of document.querySelectorAll("[aria-label]")) {
      expect(wording.has(element.getAttribute("aria-label")!)).toBe(true);
    }
  }
});
