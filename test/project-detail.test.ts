// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import {
  agentPath,
  parseAgentRoute,
  parseProjectRoute,
  parseTeamRoute,
  projectPath,
  teamPath,
} from "../ui/src/lib/hash-router";
import * as deleteConfirmation from "../ui/src/delete-confirmation";
import { S } from "../src/strings.js";
import type { ProjectInput } from "../src/projects/project.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import {
  GREETING,
  installFakeBridge,
  navLink,
  openProfile,
  select,
  textbox,
} from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});

const main = () => within(screen.getByRole("main"));
const sample: ProjectInput = {
  type: "writing",
  name: "Project notes",
  writingType: "docs",
  audience: "Readers",
  description: "Line one\nLine two",
  additionalContext: "More context",
};

async function openProject(input: ProjectInput = sample) {
  const bridge = await installFakeBridge([], [input]);
  const project = (await bridge.projectStore.list())[0];
  const user = await openProfile(input.name, S.nav.projects);
  return { bridge, project, user };
}

async function chooseDelete(user: ReturnType<typeof userEvent.setup>) {
  const name = main().getByRole("heading", { level: 1 }).textContent!;
  await user.click(main().getByRole("button", { name: S.library.actions(name) }));
  await user.click(await screen.findByRole("menuitem", { name: S.projects.detail.delete }));
}

async function openEdit() {
  const result = await openProject();
  await result.user.click(main().getByRole("link", { name: S.projects.detail.editTitle }));
  await main().findByRole("heading", { name: S.projects.detail.editTitle, level: 1 });
  return result;
}

it.each([
  { segment: "projects", pathFor: projectPath, parse: parseProjectRoute },
  { segment: "agents", pathFor: agentPath, parse: parseAgentRoute },
  { segment: "teams", pathFor: teamPath, parse: parseTeamRoute },
])(
  "builds and parses $segment routes and retains malformed ids for not-found pages",
  ({ segment, pathFor, parse }) => {
    for (const id of ["app", "my-project-2", "a".repeat(64), "a".repeat(64) + "-23"]) {
      expect(pathFor(id)).toBe(`#/${segment}/${id}`);
      expect(pathFor(id, true)).toBe(`#/${segment}/${id}/edit`);
      expect(parse(pathFor(id))).toEqual({ id, editing: false });
      expect(parse(pathFor(id, true))).toEqual({ id, editing: true });
    }
    for (const id of [
      "UPPER",
      "has_space",
      "-start",
      "end-",
      "two--parts",
      "app/extra",
      "",
      "%2F",
      "app\n",
      "a".repeat(65),
    ]) {
      expect(parse(pathFor(id))).toEqual({ id, editing: false });
      expect(parse(pathFor(id, true))).toEqual({ id, editing: true });
    }
    expect(parse(`#/${segment}`)).toEqual({ id: "", editing: false });
    for (const path of ["#/", "#/project/app", `#/${segment}-other/app`]) {
      expect(parse(path)).toBeNull();
    }
  },
);

const examples: { input: ProjectInput; labels: string[]; values: string[] }[] = [
  {
    input: {
      type: "code",
      name: "App",
      description: "Line one\nLine two",
      framework: "TypeScript",
      repoUrl: "example repo",
    },
    labels: [S.projects.fields.description, S.projects.fields.framework, S.projects.fields.repoUrl],
    values: ["Line one\nLine two", "TypeScript", "example repo"],
  },
  {
    input: {
      type: "academic",
      name: "Essay",
      course: "History",
      dueDate: "2026-12-20",
      brief: "Read\nWrite",
      canvasUrl: "course page",
    },
    labels: [
      S.projects.fields.course,
      S.projects.fields.dueDate,
      S.projects.fields.brief,
      S.projects.fields.canvasUrl,
    ],
    values: ["History", "2026-12-20", "Read\nWrite", "course page"],
  },
  {
    input: {
      type: "research",
      name: "Study",
      question: "Why?",
      sources: "One\nTwo",
      additionalContext: "More",
    },
    labels: [
      S.projects.fields.question,
      S.projects.fields.sources,
      S.projects.fields.additionalContext,
    ],
    values: ["Why?", "One\nTwo", "More"],
  },
  {
    input: sample,
    labels: [
      S.projects.fields.writingType,
      S.projects.fields.audience,
      S.projects.fields.description,
      S.projects.fields.additionalContext,
    ],
    values: [S.projects.writingTypes.docs, "Readers", "Line one\nLine two", "More context"],
  },
  {
    input: { type: "other", name: "Plan", description: "A plan" },
    labels: [S.projects.fields.description],
    values: ["A plan"],
  },
];

it.each(examples)(
  "opens $input.type from the list with its filled fields in order and a creation date",
  async ({ input, labels, values }) => {
    const { bridge, project } = await openProject(input);
    expect(location.hash).toBe(projectPath(project.id));
    expect(main().getByRole("heading", { name: project.name, level: 1 })).toBeTruthy();
    expect(main().getByText(S.types[project.type])).toBeTruthy();
    expect(navLink(S.nav.projects).getAttribute("aria-current")).toBe("page");
    expect(
      main()
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([
      S.library.recentSessions,
      S.projects.detail.details,
      S.projects.assigned.title,
      S.contextFiles.title,
    ]);
    const about = labels.indexOf(S.projects.fields.description);
    const banner = main().getByRole("heading", { level: 1 }).closest("header")!;
    expect(banner.querySelector(".profile-text")?.textContent).toBe(
      about < 0 ? undefined : values[about],
    );
    const details = main().getByRole("region", { name: S.projects.detail.details });
    expect([...details.querySelectorAll("dt")].map((item) => item.textContent)).toEqual(
      labels.filter((_, index) => index !== about),
    );
    expect([...details.querySelectorAll("dd")].map((item) => item.textContent)).toEqual(
      values.filter((_, index) => index !== about),
    );
    const time = screen.getByRole("main").querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(project.createdAt);
    expect(time?.textContent).toBe(
      new Date(project.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" }),
    );
    expect(
      main().getByRole("link", { name: S.projects.detail.editTitle }).getAttribute("href"),
    ).toBe(projectPath(project.id, true));
    expect(bridge.projects.list).toHaveBeenCalledOnce();
  },
);

it("lists only the project's sessions and starts a new one with the project chosen", async () => {
  const bridge = await installFakeBridge([savedAgent()], [sample]);
  const create = (text: string, projectId?: string) =>
    bridge.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text,
      projectId,
    });
  const mine = await create("Mine", "project-notes");
  await create("Elsewhere");
  history.replaceState(null, "", projectPath("project-notes"));
  const user = userEvent.setup();
  render(createElement(App));
  const card = within(await main().findByRole("region", { name: S.library.recentSessions }));
  expect((await card.findByRole("link", { name: "Mine" })).getAttribute("href")).toBe(
    `#/sessions/${mine.id}`,
  );
  expect(card.queryByRole("link", { name: "Elsewhere" })).toBeNull();
  await user.click(card.getByRole("link", { name: S.sessions.newSession }));
  expect(location.hash).toBe("#/sessions/new/project/project-notes");
  await waitFor(() => expect(select(S.sessions.project).value).toBe("project-notes"));
  expect(select(S.sessions.agent).value).toBe("");
  expect(navLink(S.nav.sessions).getAttribute("aria-current")).toBe("page");
});

it("shows one hint card for a project with no details and follows its breadcrumb to the list", async () => {
  const { user } = await openProject({
    type: "other",
    name: "Empty",
    description: "  ",
    additionalContext: "\n",
  });
  expect(main().getByText(S.projects.detail.empty)).toBeTruthy();
  expect(
    main()
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent),
  ).toEqual([
    S.library.recentSessions,
    S.projects.detail.details,
    S.projects.assigned.title,
    S.contextFiles.title,
  ]);
  const breadcrumb = within(main().getByRole("navigation", { name: S.profile.breadcrumb }));
  expect(breadcrumb.getByText("Empty")).toBeTruthy();
  await user.click(breadcrumb.getByRole("link", { name: S.nav.projects }));
  await screen.findByRole("heading", { name: S.nav.projects, level: 1 });
  expect(location.hash).toBe("#/projects");
  expect(navLink(S.nav.projects).getAttribute("aria-current")).toBe("page");
});

it.each([false, true])(
  "waits for the project list before opening a direct route (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge([], [sample]);
    const paused = deferred();
    const list = bridge.projects.list.getMockImplementation()!;
    bridge.projects.list.mockImplementationOnce(async () => {
      await paused.promise;
      return list();
    });
    history.replaceState(null, "", projectPath("project-notes", editing));
    render(createElement(App));
    expect(main().getByText(S.projects.detail.loading)).toBeTruthy();
    expect(main().queryByText(S.projects.detail.notFound)).toBeNull();
    await act(async () => paused.resolve());
    await main().findByRole("heading", {
      name: editing ? S.projects.detail.editTitle : sample.name,
      level: 1,
    });
    expect(main().queryByText(S.projects.detail.loading)).toBeNull();
  },
);

it.each([false, true])(
  "shows the load error without a not-found message (editing: %s)",
  async (editing) => {
    const bridge = await installFakeBridge([], [sample]);
    bridge.projects.list.mockResolvedValueOnce({ ok: false, code: "storage" });
    history.replaceState(null, "", projectPath("project-notes", editing));
    render(createElement(App));
    expect((await main().findByRole("alert")).textContent).toBe(S.projects.loadError);
    expect(main().queryByText(S.projects.detail.notFound)).toBeNull();
    expect(main().queryByText(S.projects.detail.loading)).toBeNull();
    expect(main().getByRole("link", { name: S.common.home })).toBeTruthy();
  },
);

it.each([
  "#/projects/missing",
  "#/projects/missing/edit",
  "#/projects/UPPER",
  "#/projects/two--parts",
  "#/projects/",
  "#/projects/%2F",
  "#/projects/project-notes/extra",
])("shows a not-found state with a home link for %s", async (route) => {
  await installFakeBridge([], [sample]);
  const user = userEvent.setup();
  history.replaceState(null, "", route);
  render(createElement(App));
  await main().findByText(S.projects.detail.notFound);
  expect(main().queryByRole("link", { name: S.projects.detail.editTitle })).toBeNull();
  await user.click(main().getByRole("link", { name: S.common.home }));
  await screen.findByRole("heading", { name: GREETING, level: 1 });
  expect(location.hash).toBe("#/");
});

it("edits pre-filled fields with a fixed type and updates the detail page and list without reloading", async () => {
  const { bridge, project, user } = await openEdit();
  expect(location.hash).toBe(projectPath(project.id, true));
  expect(main().queryByRole("radiogroup")).toBeNull();
  expect(main().getAllByText(S.types.writing)).toHaveLength(2);
  expect(textbox(S.projects.fields.name).value).toBe(sample.name);
  expect(textbox(S.projects.fields.description).value).toBe(sample.description);
  expect(textbox(S.projects.fields.additionalContext).value).toBe(sample.additionalContext);
  expect(select(S.projects.fields.writingType).value).toBe("docs");
  expect(navLink(S.nav.projects).getAttribute("aria-current")).toBe("page");
  await user.clear(textbox(S.projects.fields.name));
  await user.type(textbox(S.projects.fields.name), "  Revised notes  ");
  await user.selectOptions(select(S.projects.fields.writingType), "blog");
  await user.clear(textbox(S.projects.fields.audience));
  await user.click(main().getByRole("button", { name: S.edit.save }));
  await main().findByRole("heading", { name: "Revised notes", level: 1 });
  expect(location.hash).toBe(projectPath(project.id));
  expect(main().getByText(S.projects.writingTypes.blog)).toBeTruthy();
  expect(main().queryByText(S.projects.fields.audience)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.update).toHaveBeenCalledExactlyOnceWith(project.id, {
    ...sample,
    name: "Revised notes",
    writingType: "blog",
    audience: "",
  });
  expect(bridge.projects.create).not.toHaveBeenCalled();
  expect(bridge.projects.list).toHaveBeenCalledOnce();
  expect(await bridge.projectStore.list()).toEqual([
    expect.objectContaining({
      id: project.id,
      name: "Revised notes",
      createdAt: project.createdAt,
    }),
  ]);
  await user.click(navLink(S.nav.projects));
  expect(
    main()
      .getByRole("link", { name: /Revised notes/ })
      .getAttribute("href"),
  ).toBe(projectPath(project.id));
});

it("cancels an edited form back to the saved detail page", async () => {
  const { bridge, project, user } = await openEdit();
  await user.type(textbox(S.projects.fields.name), " changed");
  await user.click(main().getByRole("button", { name: S.builder.cancel }));
  await main().findByRole("heading", { name: sample.name, level: 1 });
  expect(location.hash).toBe(projectPath(project.id));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.update).not.toHaveBeenCalled();
});

it.each(["untouched", "restored"])("leaves an %s edit without prompting", async (kind) => {
  const { user, bridge } = await openEdit();
  if (kind === "restored") {
    await user.type(textbox(S.projects.fields.name), "x");
    await user.keyboard("{Backspace}");
  }
  await user.click(navLink(S.nav.projects));
  await main().findByRole("heading", { name: S.nav.projects, level: 1 });
  expect(location.hash).toBe("#/projects");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.projects.update).not.toHaveBeenCalled();
});

it("prompts before leaving a changed edit and preserves the form when staying", async () => {
  const { user, project } = await openEdit();
  await user.clear(textbox(S.projects.fields.description));
  await user.click(navLink(S.nav.projects));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.stay }));
  expect(location.hash).toBe(projectPath(project.id, true));
  expect(textbox(S.projects.fields.description).value).toBe("");
  await user.click(navLink(S.nav.projects));
  await screen.findByRole("dialog", { name: S.builder.leaveTitle });
  await user.click(screen.getByRole("button", { name: S.builder.discard }));
  await user.click(main().getByRole("link", { name: /Project notes/ }));
  await main().findByRole("heading", { name: sample.name, level: 1 });
});

it.each(["invalid", "storage"] as const)(
  "keeps edits after an update %s error and allows retry",
  async (code) => {
    const { bridge, project, user } = await openEdit();
    bridge.projects.update.mockResolvedValueOnce({ ok: false, code });
    await user.type(textbox(S.projects.fields.name), " changed");
    await user.click(main().getByRole("button", { name: S.edit.save }));
    expect((await main().findByRole("alert")).textContent).toBe(
      code === "invalid" ? S.projects.invalidError : S.projects.saveError,
    );
    expect(location.hash).toBe(projectPath(project.id, true));
    expect(textbox(S.projects.fields.name).value).toBe(sample.name + " changed");
    expect(await bridge.projectStore.list()).toEqual([project]);
    await user.click(main().getByRole("button", { name: S.edit.save }));
    await main().findByRole("heading", { name: sample.name + " changed", level: 1 });
    expect(bridge.projects.update).toHaveBeenCalledTimes(2);
  },
);

it("confirms project deletion, removes its entry and returns to the list", async () => {
  const { bridge, project, user } = await openProject();
  await chooseDelete(user);
  let dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  expect(dialog.getByText(S.projects.detail.deleteDescription)).toBeTruthy();
  expect(dialog.getByText(project.name)).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(bridge.projects.delete).not.toHaveBeenCalled();
  expect(location.hash).toBe(projectPath(project.id));
  await chooseDelete(user);
  dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.projects.detail.delete }));
  await screen.findByText(S.home.noProjects);
  expect(location.hash).toBe("#/projects");
  expect(screen.queryByRole("link", { name: /Project notes/ })).toBeNull();
  expect(bridge.projects.delete).toHaveBeenCalledExactlyOnceWith(project.id);
  expect(bridge.projects.list).toHaveBeenCalledOnce();
  expect(await bridge.projectStore.list()).toEqual([]);
});

it("closes the dialog, removes the entry and returns to the list when the project is already gone", async () => {
  const { bridge, project, user } = await openProject();
  await bridge.projectStore.delete(project.id);
  await chooseDelete(user);
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.projects.detail.delete }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await main().findByText(S.home.noProjects);
  expect(screen.queryByRole("link", { name: /Project notes/ })).toBeNull();
  expect(location.hash).toBe("#/projects");
  expect(bridge.projects.delete).toHaveBeenCalledExactlyOnceWith(project.id);
});

it("retains the project delete descriptor when cancelling the dialog", async () => {
  const original = deleteConfirmation.DeleteConfirmation;
  const confirmation = vi
    .spyOn(deleteConfirmation, "DeleteConfirmation")
    .mockImplementation((props) => createElement(original, props));
  const { bridge, project, user } = await openProject();
  await chooseDelete(user);
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.builder.cancel }));
  expect(confirmation.mock.calls.at(-1)?.[0]).toMatchObject({
    open: false,
    title: S.projects.detail.deleteTitle,
    description: S.projects.detail.deleteDescription,
    name: project.name,
    confirmLabel: S.projects.detail.delete,
    cancelLabel: S.builder.cancel,
  });
  expect(bridge.projects.delete).not.toHaveBeenCalled();
  expect(location.hash).toBe(projectPath(project.id));
});

it("keeps the delete dialog open with an error on failure and allows retry", async () => {
  const { bridge, project, user } = await openProject();
  bridge.projects.delete.mockResolvedValueOnce({ ok: false, code: "storage" });
  await chooseDelete(user);
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  await user.click(dialog.getByRole("button", { name: S.projects.detail.delete }));
  expect((await dialog.findByRole("alert")).textContent).toBe(S.projects.detail.deleteError);
  expect(location.hash).toBe(projectPath(project.id));
  expect(await bridge.projectStore.list()).toEqual([project]);
  await user.click(dialog.getByRole("button", { name: S.projects.detail.delete }));
  await screen.findByText(S.home.noProjects);
  expect(bridge.projects.delete).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("blocks duplicate deletes and keeps the confirmation open while deleting", async () => {
  const { bridge, project, user } = await openProject();
  const paused = deferred();
  const remove = bridge.projects.delete.getMockImplementation()!;
  bridge.projects.delete.mockImplementationOnce(async (id) => {
    await paused.promise;
    return remove(id);
  });
  await chooseDelete(user);
  const dialog = within(await screen.findByRole("dialog", { name: S.projects.detail.deleteTitle }));
  const confirm = dialog.getByRole("button", {
    name: S.projects.detail.delete,
  }) as HTMLButtonElement;
  await user.dblClick(confirm);
  expect(confirm.disabled).toBe(true);
  expect(
    (dialog.getByRole("button", { name: S.builder.cancel }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: S.projects.detail.deleteTitle })).toBeTruthy();
  expect(bridge.projects.delete).toHaveBeenCalledOnce();
  expect(await bridge.projectStore.list()).toEqual([project]);
  await act(async () => paused.resolve());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(location.hash).toBe("#/projects");
});
