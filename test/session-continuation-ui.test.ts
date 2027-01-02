// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { SessionLauncher } from "../ui/src/sessions/session-launcher";
import { NEW_SESSION_ROUTE, sessionContinuePath, sessionPath } from "../ui/src/lib/hash-router";
import type { Session } from "../src/sessions/session.js";
import { S } from "../src/strings.js";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";
import { deferred, savedAgent, identity } from "./agent-fixtures.js";

const text = S.sessions.continue;
const fakes: Awaited<ReturnType<typeof installFakeBridge>>[] = [];
const grace = savedAgent({
  id: "grace",
  identity: identity({ name: "Grace", role: "", color: "green" }),
});
afterEach(() => {
  cleanup();
  for (const fake of fakes.splice(0)) fake.sessionRunner.stopAll();
  localStorage.clear();
  history.replaceState(null, "", "#/");
  vi.restoreAllMocks();
});

async function fixture() {
  const f = await installFakeBridge(
    [savedAgent(), grace],
    [
      { name: "Original project", type: "code" },
      { name: "Other project", type: "code" },
    ],
  );
  fakes.push(f);
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const project = (await f.projectStore.list()).find(
    (project) => project.name === "Original project",
  )!;
  const created = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    projectId: project.id,
    text: "Earlier prompt",
    title: "Earlier title",
  });
  const original = await f.sessionStore.appendMessage(created.id, {
    id: "reply",
    role: "agent",
    text: "Earlier answer",
    createdAt: created.createdAt,
  });
  await f.profileStore.save({ defaultAgentId: "grace", defaultProjectId: "other-project" });
  const open = (path = sessionContinuePath(original.id)) => {
    history.replaceState(null, "", path);
    return render(createElement(App));
  };
  return { ...f, original, project, open, user: userEvent.setup() };
}

it.each([
  { reply: false, running: false, sending: false, failed: false, disabled: true },
  { reply: true, running: false, sending: false, failed: false, disabled: false },
  { reply: true, running: false, sending: false, failed: true, disabled: false },
  { reply: true, running: true, sending: false, failed: false, disabled: true },
  { reply: true, running: false, sending: true, failed: false, disabled: true },
])("sets Continue availability for %j", async ({ reply, running, sending, failed, disabled }) => {
  const createdAt = "2026-01-01T00:00:00.000Z";
  const session: Session = {
    id: "original",
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    title: "Title",
    createdAt,
    updatedAt: createdAt,
    messages: [
      { id: "prompt", role: "user", text: "Prompt", createdAt },
      ...(reply
        ? [
            {
              id: "reply",
              role: "agent" as const,
              text: "Answer",
              createdAt,
              ...(failed ? { failed: true as const } : {}),
            },
          ]
        : []),
    ],
  };
  const onContinue = vi.fn();
  render(
    createElement(SessionChat, {
      session,
      agentsReady: true,
      turn: { running, text: "" },
      sending,
      onSend: async () => true,
      error: false,
      onContinue,
    }),
  );
  expect(button(text.button).disabled).toBe(disabled);
  await userEvent.setup().click(button(text.button));
  expect(onContinue).toHaveBeenCalledTimes(disabled ? 0 : 1);
});

it("navigates from the header, follows streaming state, and keeps the Sessions nav active", async () => {
  const f = await fixture();
  f.open(sessionPath(f.original.id));
  await screen.findByRole("heading", { name: f.original.title });
  act(() => f.emitSession({ sessionId: f.original.id, type: "started" }));
  expect(button(text.button).disabled).toBe(true);
  act(() =>
    f.emitSession({
      sessionId: f.original.id,
      type: "done",
      message: { id: "done", role: "agent", text: "Done", createdAt: f.original.createdAt },
    }),
  );
  expect(button(text.button).disabled).toBe(false);
  await f.user.click(button(text.button));
  await screen.findByRole("combobox", { name: S.sessions.agent });
  expect(location.hash).toBe(sessionContinuePath(f.original.id));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: S.sessions.launcher }));
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.getByRole("link", { name: S.nav.sessions }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("main").classList.contains("sessions-page")).toBe(true);
});

it("preselects the original resources over profile defaults and shows the note and links", async () => {
  const f = await fixture();
  f.open();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await waitFor(() => expect(select(S.sessions.agent).value).toBe("ada"));
  expect(select(S.sessions.project).value).toBe(f.project.id);
  const link = screen.getByRole("link", { name: f.original.title });
  expect(link.parentElement?.textContent).toBe(`${text.continuing} ${f.original.title}`);
  expect(link.getAttribute("href")).toBe(sessionPath(f.original.id));
  expect(screen.getByRole("link", { name: text.startFresh }).getAttribute("href")).toBe(
    NEW_SESSION_ROUTE,
  );
  await f.user.click(link);
  await screen.findByRole("heading", { name: f.original.title });
  expect(location.hash).toBe(sessionPath(f.original.id));
});

it("allows changing both selections, sends continueFrom, and lists the new session with its source link", async () => {
  const f = await fixture();
  f.open();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await f.user.selectOptions(select(S.sessions.agent), "grace");
  await f.user.selectOptions(select(S.sessions.project), "other-project");
  await f.user.type(textbox(S.sessions.message), "Continue with a different agent");
  await f.user.click(button(S.sessions.send));
  expect(f.sessions.send).toHaveBeenCalledExactlyOnceWith(null, {
    agentId: "grace",
    projectId: "other-project",
    text: "Continue with a different agent",
    continueFrom: f.original.id,
  });
  await screen.findByRole("heading", { name: "Continue with a different agent" });
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      result: "Continued answer",
      session_id: "thread",
    }),
  );
  await waitFor(() => expect(f.sessionRunner.busy()).toBe(false));
  const link = await screen.findByRole("link", { name: f.original.title });
  expect(link.parentElement?.textContent).toBe(`${text.continuedFrom} ${f.original.title}`);
  expect(link.getAttribute("href")).toBe(sessionPath(f.original.id));
  const list = within(screen.getByRole("complementary", { name: S.sessions.list }));
  expect(
    await list.findByRole("link", { name: /^Continue with a different agent Grace / }),
  ).toBeTruthy();
  expect(await list.findByRole("link", { name: /^Earlier title Ada Earlier prompt/ })).toBeTruthy();
});

it("starts fresh with normal profile defaults and sends no continuation", async () => {
  const f = await fixture();
  f.open();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await f.user.type(textbox(S.sessions.message), "Discard this draft");
  await f.user.click(screen.getByRole("link", { name: text.startFresh }));
  await waitFor(() => expect(location.hash).toBe(NEW_SESSION_ROUTE));
  expect(textbox(S.sessions.message).value).toBe("");
  expect(select(S.sessions.agent).value).toBe("grace");
  expect(select(S.sessions.project).value).toBe("other-project");
  expect(screen.queryByText(text.continuing)).toBeNull();
  f.sessions.send.mockResolvedValueOnce({ ok: true, value: { error: "unsupported" } });
  await f.user.type(textbox(S.sessions.message), "Fresh prompt");
  await f.user.click(button(S.sessions.send));
  expect(f.sessions.send).toHaveBeenCalledExactlyOnceWith(null, {
    agentId: "grace",
    projectId: "other-project",
    text: "Fresh prompt",
  });
});

it.each(["agent", "project", "both"])(
  "leaves deleted %s selections empty without using profile defaults",
  async (removed) => {
    const f = await fixture();
    if (removed !== "project") await f.store.delete("ada");
    if (removed !== "agent") await f.projectStore.delete(f.project.id);
    f.open();
    await screen.findByRole("combobox", { name: S.sessions.agent });
    await waitFor(() =>
      expect(select(S.sessions.agent).value).toBe(removed === "project" ? "ada" : ""),
    );
    expect(select(S.sessions.project).value).toBe(removed === "agent" ? f.project.id : "");
    if (removed !== "project") {
      expect(screen.getByText(text.deletedAgent)).toBeTruthy();
      await f.user.type(textbox(S.sessions.message), "Question");
      expect(button(S.sessions.send).disabled).toBe(true);
      await f.user.selectOptions(select(S.sessions.agent), "grace");
      expect(button(S.sessions.send).disabled).toBe(false);
      expect(screen.queryByText(text.deletedAgent)).toBeNull();
    } else expect(screen.queryByText(text.deletedAgent)).toBeNull();
  },
);

it("shows the deleted agent explanation even with no agents left", async () => {
  const f = await fixture();
  await f.store.delete("ada");
  await f.store.delete("grace");
  f.open();
  expect(await screen.findByText(text.deletedAgent)).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: S.sessions.agent })).toBeNull();
  expect(screen.getByRole("link", { name: text.startFresh })).toBeTruthy();
});

it("waits for resources, then initializes once and preserves a changed selection", async () => {
  const f = await fixture();
  const props = {
    continuation: f.original,
    agents: [],
    projects: [],
    templates: [],
    loading: true,
    resourcesError: false,
    sending: false,
    onSend: vi.fn(async () => true),
  };
  const view = render(createElement(SessionLauncher, props));
  expect(screen.queryByText(text.deletedAgent)).toBeNull();
  const loaded = { ...props, agents: [savedAgent(), grace], projects: [f.project], loading: false };
  view.rerender(createElement(SessionLauncher, loaded));
  expect(select(S.sessions.agent).value).toBe("ada");
  expect(select(S.sessions.project).value).toBe(f.project.id);
  await f.user.selectOptions(select(S.sessions.agent), "grace");
  view.rerender(
    createElement(SessionLauncher, {
      ...loaded,
      profile: { defaultAgentId: "ada" },
      continuation: { ...f.original },
    }),
  );
  expect(select(S.sessions.agent).value).toBe("grace");
});

it("shows a safe load error with Retry and the fresh-session link, then recovers", async () => {
  const f = await fixture();
  f.sessions.get.mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open();
  expect(await screen.findByText(text.loadError)).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: S.sessions.message })).toBeNull();
  expect(screen.getByRole("link", { name: text.startFresh }).getAttribute("href")).toBe(
    NEW_SESSION_ROUTE,
  );
  await f.user.click(button(S.common.retry));
  await screen.findByRole("combobox", { name: S.sessions.agent });
  expect(select(S.sessions.agent).value).toBe("ada");
  expect(f.sessions.get).toHaveBeenCalledTimes(2);
});

it("reports an original deleted after loading the composer and retains the unsent draft", async () => {
  const f = await fixture();
  f.open();
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await fs.rm(join(f.root, "sessions", f.original.id), { recursive: true });
  await f.user.type(textbox(S.sessions.message), "Keep my draft");
  await f.user.click(button(S.sessions.send));
  expect(await screen.findByText(text.loadError)).toBeTruthy();
  expect(textbox(S.sessions.message).value).toBe("Keep my draft");
  expect(await fs.readdir(join(f.root, "sessions"))).toEqual([]);
  expect(f.sessionSpawn.start).not.toHaveBeenCalled();
});

it.each(["deleted", "corrupt"])(
  "displays a %s original as unavailable and still lets the continuation open",
  async (condition) => {
    const f = await fixture();
    const continued = await f.sessionStore.create({
      agentId: "ada",
      agentName: "Ada",
      agentBackend: "claude",
      text: "New session",
      continuedFrom: {
        sessionId: f.original.id,
        title: f.original.title,
        context: "Saved context",
      },
    });
    if (condition === "deleted")
      await fs.rm(join(f.root, "sessions", f.original.id), { recursive: true });
    else await fs.writeFile(join(f.root, "sessions", f.original.id, "session.json"), "{");
    f.open(sessionPath(continued.id));
    expect(
      await screen.findByText(`${text.continuedFrom} ${f.original.title} ${text.unavailable}`),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: f.original.title })).toBeNull();
    expect(screen.getByRole("heading", { name: "New session" })).toBeTruthy();
  },
);

it("retries a source read failure without incorrectly marking the original deleted", async () => {
  const f = await fixture();
  const continued = await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "New session",
    continuedFrom: { sessionId: f.original.id, title: f.original.title, context: "Saved context" },
  });
  f.sessions.get
    .mockResolvedValueOnce({ ok: true, value: continued })
    .mockResolvedValueOnce({ ok: false, code: "storage" });
  f.open(sessionPath(continued.id));
  await screen.findByText(text.loadError);
  expect(screen.queryByText(text.unavailable, { exact: false })).toBeNull();
  await f.user.click(button(S.common.retry));
  expect(await screen.findByRole("link", { name: f.original.title })).toBeTruthy();
});

it("ignores a late original load after starting fresh", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.sessions.get>>>();
  f.sessions.get.mockReturnValueOnce(pending.promise);
  f.open();
  await f.user.click(screen.getByRole("link", { name: S.sessions.newSession }));
  await screen.findByRole("combobox", { name: S.sessions.agent });
  await act(async () => pending.resolve({ ok: true, value: f.original }));
  expect(location.hash).toBe(NEW_SESSION_ROUTE);
  expect(screen.queryByText(text.continuing)).toBeNull();
  expect(select(S.sessions.agent).value).toBe("grace");
});

it("shows the continuation budget message from a turn error event", async () => {
  const f = await fixture();
  f.open(sessionPath(f.original.id));
  await screen.findByRole("heading", { name: f.original.title });
  act(() => f.emitSession({ sessionId: f.original.id, type: "started" }));
  act(() =>
    f.emitSession({ sessionId: f.original.id, type: "error", code: "continuationTooLarge" }),
  );
  expect(await screen.findByText(S.sessions.errors.continuationTooLarge)).toBeTruthy();
  expect(screen.queryByText(S.sessions.errors.failed)).toBeNull();
});

it("reloads hand-dropped templates when opening the continuation launcher", async () => {
  const f = await fixture();
  f.open(sessionPath(f.original.id));
  await screen.findByRole("heading", { name: f.original.title });
  await waitFor(() => expect(f.templates.list).toHaveBeenCalledOnce());
  await fs.writeFile(join(f.root, "templates", "My Notes.md"), "Fresh notes");
  await f.user.click(button(text.button));
  await screen.findByRole("option", { name: "My Notes" });
  await f.user.selectOptions(select(S.templates.pick), "My Notes.md");
  expect(textbox(S.sessions.message).value).toBe("Fresh notes");
  expect(f.templates.list).toHaveBeenCalledTimes(2);
});
