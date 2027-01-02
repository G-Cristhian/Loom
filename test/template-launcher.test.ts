// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { SessionLauncher } from "../ui/src/sessions/session-launcher";
import { Composer } from "../ui/src/sessions/session-chat";
import { S } from "../src/strings.js";
import type { SavedTemplate } from "../src/templates/template.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
const templates: SavedTemplate[] = [
  {
    id: "research.md",
    name: "Research",
    text: "  Research this.\n",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "review.md",
    name: "Review",
    text: "Review this code.",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];
function fixture(items = templates) {
  const onSend = vi.fn(async () => true);
  const props = {
    templates: items,
    agents: [savedAgent()],
    projects: [],
    loading: false,
    resourcesError: false,
    sending: false,
    onSend,
  };
  const view = render(createElement(SessionLauncher, props));
  return { user: userEvent.setup(), onSend, props, ...view };
}

it("hides the picker when there are no templates", () => {
  fixture([]);
  expect(screen.queryByRole("combobox", { name: S.templates.pick })).toBeNull();
  expect(textbox(S.sessions.message).value).toBe("");
});

it("places Template between Agent and Project with No template selected", () => {
  const f = fixture();
  f.rerender(
    createElement(SessionLauncher, {
      ...f.props,
      projects: [
        {
          id: "app",
          type: "code",
          name: "App",
          createdAt: "2026-01-01T00:00:00.000Z",
          agents: [],
          contextFiles: [],
          additionalContext: "",
        },
      ],
    }),
  );
  expect(screen.getAllByRole("combobox")).toEqual([
    select(S.sessions.agent),
    select(S.templates.pick),
    select(S.sessions.project),
  ]);
  expect(select(S.templates.pick).value).toBe("");
  expect(screen.getByRole("option", { name: S.templates.none })).toBeTruthy();
});

it("fills empty text immediately, replaces an untouched fill, and re-fills the same template after clearing", async () => {
  const f = fixture();
  await f.user.selectOptions(select(S.templates.pick), "research.md");
  expect(textbox(S.sessions.message).value).toBe(templates[0].text);
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.selectOptions(select(S.templates.pick), "review.md");
  expect(textbox(S.sessions.message).value).toBe(templates[1].text);
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.clear(textbox(S.sessions.message));
  expect(select(S.templates.pick).value).toBe("");
  await f.user.selectOptions(select(S.templates.pick), "review.md");
  expect(textbox(S.sessions.message).value).toBe(templates[1].text);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("fills whitespace-only composer text without asking, including reselecting the same template", async () => {
  const f = fixture();
  await f.user.type(textbox(S.sessions.message), "  \n \n");
  await f.user.selectOptions(select(S.templates.pick), "research.md");
  expect(textbox(S.sessions.message).value).toBe(templates[0].text);
  expect(screen.queryByRole("dialog")).toBeNull();
  await f.user.clear(textbox(S.sessions.message));
  await f.user.type(textbox(S.sessions.message), " \n ");
  await f.user.selectOptions(select(S.templates.pick), "research.md");
  expect(textbox(S.sessions.message).value).toBe(templates[0].text);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["typed", "edited"])(
  "asks before replacing %s text and confirms the new selection and fill",
  async (kind) => {
    const f = fixture();
    if (kind === "edited") await f.user.selectOptions(select(S.templates.pick), "research.md");
    await f.user.type(textbox(S.sessions.message), "My words");
    const previousText = textbox(S.sessions.message).value;
    const previousId = select(S.templates.pick).value;
    const picker = select(S.templates.pick);
    const composer = textbox(S.sessions.message);
    await f.user.selectOptions(picker, "review.md");
    const dialog = within(screen.getByRole("dialog", { name: S.templates.replaceTitle }));
    expect(dialog.getByText(S.templates.replaceDescription)).toBeTruthy();
    expect(composer.value).toBe(previousText);
    expect(picker.value).toBe(previousId);
    await f.user.click(dialog.getByRole("button", { name: S.templates.replace }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(composer.value).toBe(templates[1].text);
    expect(picker.value).toBe("review.md");
  },
);

it.each(["keep", "escape"])(
  "keeps edited text and the previous selection on %s",
  async (action) => {
    const f = fixture();
    await f.user.selectOptions(select(S.templates.pick), "research.md");
    await f.user.type(textbox(S.sessions.message), "Extra");
    const previousText = textbox(S.sessions.message).value;
    await f.user.selectOptions(select(S.templates.pick), "review.md");
    if (action === "keep") await f.user.click(button(S.templates.keep));
    else await f.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(textbox(S.sessions.message).value).toBe(previousText);
    expect(select(S.templates.pick).value).toBe("research.md");
    await f.user.selectOptions(select(S.templates.pick), "review.md");
    expect(screen.getByRole("dialog", { name: S.templates.replaceTitle })).toBeTruthy();
  },
);

it.each([false, true])("No template leaves the text alone (edited: %s)", async (edited) => {
  const f = fixture();
  await f.user.selectOptions(select(S.templates.pick), "research.md");
  if (edited) await f.user.type(textbox(S.sessions.message), " edits");
  const text = textbox(S.sessions.message).value;
  await f.user.selectOptions(select(S.templates.pick), "");
  expect(textbox(S.sessions.message).value).toBe(text);
  expect(select(S.templates.pick).value).toBe("");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("sends the filled text unchanged and clears it on success", async () => {
  const f = fixture();
  await f.user.selectOptions(select(S.sessions.agent), "ada");
  await f.user.selectOptions(select(S.templates.pick), "research.md");
  await f.user.click(button(S.sessions.send));
  expect(f.onSend).toHaveBeenCalledExactlyOnceWith({ agentId: "ada", text: templates[0].text });
  expect(textbox(S.sessions.message).value).toBe("");
  expect(select(S.templates.pick).value).toBe("");
});

it("keeps existing uncontrolled Composer behavior for chat, including failed sends", async () => {
  const onSend = vi.fn(async () => false);
  const user = userEvent.setup();
  render(createElement(Composer, { disabled: false, onSend }));
  await user.type(textbox(S.sessions.message), "Chat message");
  await user.click(button(S.sessions.send));
  expect(onSend).toHaveBeenCalledWith("Chat message");
  expect(textbox(S.sessions.message).value).toBe("Chat message");
  onSend.mockResolvedValueOnce(true);
  await user.keyboard("{Shift>}{Tab}{/Shift}{Enter}");
  await waitFor(() => expect(textbox(S.sessions.message).value).toBe(""));
});

it.each(["failed", "pending"])(
  "allows sessions to start while the template load is %s",
  async (kind) => {
    const f = await installFakeBridge([savedAgent()]);
    const pending = deferred<Awaited<ReturnType<typeof f.templates.list>>>();
    f.templates.list.mockReturnValueOnce(
      kind === "failed" ? Promise.resolve({ ok: false, code: "storage" }) : pending.promise,
    );
    f.sessions.send.mockImplementationOnce(async (_id, input) => {
      const session = await f.sessionStore.create({
        ...input,
        agentName: "Ada",
        agentBackend: "claude",
      });
      return { ok: true, value: { sessionId: session.id } };
    });
    history.replaceState(null, "", "#/sessions/new");
    render(createElement(App));
    await screen.findByRole("combobox", { name: S.sessions.agent });
    expect(screen.queryByRole("combobox", { name: S.templates.pick })).toBeNull();
    expect(screen.queryByText(S.templates.loadError)).toBeNull();
    const user = userEvent.setup();
    await user.selectOptions(select(S.sessions.agent), "ada");
    await user.type(textbox(S.sessions.message), "Start normally");
    await user.click(button(S.sessions.send));
    expect(await screen.findByRole("heading", { name: "Start normally" })).toBeTruthy();
    expect(f.sessions.send).toHaveBeenCalledExactlyOnceWith(null, {
      agentId: "ada",
      text: "Start normally",
    });
    if (kind === "pending") await act(async () => pending.resolve({ ok: true, value: [] }));
  },
);

it("reloads hand-dropped templates when returning to the new-session launcher", async () => {
  const f = await installFakeBridge([savedAgent()]);
  history.replaceState(null, "", "#/sessions/new");
  render(createElement(App));
  await screen.findByRole("combobox", { name: S.sessions.agent });
  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: S.nav.files }));
  await screen.findByText(S.templates.emptyAdd);
  await fs.writeFile(join(f.root, "templates", "My Notes.md"), "Fresh notes");
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await user.click(screen.getAllByRole("link", { name: S.sessions.newSession })[0]);
  await screen.findByRole("option", { name: "My Notes" });
  await user.selectOptions(select(S.templates.pick), "My Notes.md");
  expect(textbox(S.sessions.message).value).toBe("Fresh notes");
  expect(f.templates.list).toHaveBeenCalledTimes(3);
});

it("hides cached templates when reloading them fails in the launcher", async () => {
  const f = await installFakeBridge([savedAgent()]);
  await f.templateStore.save({ name: "Research", text: "Research this" });
  history.replaceState(null, "", "#/files");
  render(createElement(App));
  await screen.findByRole("region", { name: "Research" });
  f.templates.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await user.click(screen.getAllByRole("link", { name: S.sessions.newSession })[0]);
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await waitFor(() =>
    expect(screen.queryByRole("combobox", { name: S.templates.pick })).toBeNull(),
  );
  expect(screen.queryByText(S.templates.loadError)).toBeNull();
});
