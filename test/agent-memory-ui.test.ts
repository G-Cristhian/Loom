// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AgentProfile } from "../ui/src/agent-profile";
import { App } from "../ui/src/App";
import { SessionChat } from "../ui/src/sessions/session-chat";
import { MAX_AGENT_MEMORY } from "../src/agents/agent-memory.js";
import { S } from "../src/strings.js";
import { savedAgent, deferred } from "./agent-fixtures.js";
import { button, installFakeBridge, textbox, openSection } from "./fake-bridge.js";

const fixtures: Awaited<ReturnType<typeof installFakeBridge>>[] = [];
afterEach(() => {
  cleanup();
  fixtures.splice(0).forEach((f) => f.sessionRunner.stopAll());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
async function fixture(enabled = true) {
  const agent = savedAgent();
  agent.memory.enabled = enabled;
  agent.memory.seed = "Seed";
  const f = await installFakeBridge([agent]);
  fixtures.push(f);
  const profile = () =>
    render(
      createElement(AgentProfile, {
        agent,
        projects: [],
        projectsLoading: false,
        projectsLoadError: false,
        teams: [],
        teamsLoading: false,
        teamsLoadError: false,
        onDelete: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
  const session = async (cliId = true) => {
    const saved = await f.sessionStore.create({
      agentId: agent.id,
      agentName: "Ada",
      agentBackend: "claude",
      text: "Question",
    });
    if (cliId) await f.sessionStore.setCliSessionId(saved.id, "existing-thread");
    return f.sessionStore.get(saved.id);
  };
  const openSession = async (cliId = true) => {
    const saved = await session(cliId);
    history.replaceState(null, "", `#/sessions/${saved.id}`);
    render(createElement(App));
    await screen.findByRole("heading", { name: "Question" });
    return saved;
  };
  return { ...f, agent, profile, session, openSession };
}

it("loads the editor from memory, shows the count and read-only enabled state, and saves exact text", async () => {
  const f = await fixture();
  await f.store.saveMemory("ada", "Saved file\n");
  f.profile();
  const editor = (await screen.findByRole("textbox", {
    name: S.memory.editor,
  })) as HTMLTextAreaElement;
  expect(editor.value).toBe("Saved file\n");
  expect(screen.getByText(S.memory.count(editor.value.length, MAX_AGENT_MEMORY))).toBeTruthy();
  expect(screen.getByText(S.memory.on)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: S.memory.enabled })).toBeNull();
  expect(button(S.memory.save).disabled).toBe(true);
  const pending = deferred();
  const save = f.saveMemory.getMockImplementation()!;
  f.saveMemory.mockImplementationOnce(async (...args) => {
    await pending.promise;
    return save(...args);
  });
  const value = " Edited\n\n  ";
  fireEvent.change(editor, { target: { value } });
  await userEvent.setup().click(button(S.memory.save));
  expect(button(S.memory.saving).disabled).toBe(true);
  expect(editor.disabled).toBe(true);
  await act(async () => pending.resolve());
  await screen.findByText(S.memory.saved);
  expect(f.saveMemory).toHaveBeenCalledExactlyOnceWith("ada", value);
  expect(await f.store.readMemory("ada")).toEqual({ text: value, overLimit: false });
  expect(button(S.memory.save).disabled).toBe(true);
  expect(screen.getByText(S.memory.saved).getAttribute("aria-live")).toBe("polite");
});

it("shows truncated over-limit memory and allows saving at the cap", async () => {
  const f = await fixture();
  await fs.writeFile(join(f.root, "agents", "ada", "memory.md"), "x".repeat(MAX_AGENT_MEMORY + 1));
  f.profile();
  const editor = (await screen.findByRole("textbox", {
    name: S.memory.editor,
  })) as HTMLTextAreaElement;
  expect(editor.value).toHaveLength(MAX_AGENT_MEMORY);
  expect(screen.getByText(S.memory.overLimit(MAX_AGENT_MEMORY))).toBeTruthy();
  expect(button(S.memory.save).disabled).toBe(false);
  fireEvent.change(editor, { target: { value: "y".repeat(MAX_AGENT_MEMORY) } });
  expect(button(S.memory.save).disabled).toBe(false);
  await userEvent.setup().click(button(S.memory.save));
  await screen.findByText(S.memory.saved);
  expect(screen.queryByText(S.memory.overLimit(MAX_AGENT_MEMORY))).toBeNull();
  expect((await f.store.readMemory("ada")).text).toHaveLength(MAX_AGENT_MEMORY);
  fireEvent.change(editor, { target: { value: "y".repeat(MAX_AGENT_MEMORY + 1) } });
  expect(button(S.memory.save).disabled).toBe(true);
});

it("cancels clearing without touching edits or disk, then confirms an empty file and restores focus", async () => {
  const f = await fixture();
  f.profile();
  const editor = (await screen.findByRole("textbox", {
    name: S.memory.editor,
  })) as HTMLTextAreaElement;
  const user = userEvent.setup();
  fireEvent.change(editor, { target: { value: "Unsaved" } });
  const clear = button(S.memory.clear);
  await user.click(clear);
  expect(screen.getByRole("dialog", { name: S.memory.clearTitle })).toBeTruthy();
  expect(screen.getByText(S.memory.clearDescription)).toBeTruthy();
  await user.click(button(S.builder.cancel));
  expect(editor.value).toBe("Unsaved");
  expect(f.saveMemory).not.toHaveBeenCalled();
  expect((await f.store.readMemory("ada")).text).toBe("Seed");
  await waitFor(() => expect(document.activeElement).toBe(clear));
  await user.click(clear);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: S.memory.clear }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(editor.value).toBe("");
  expect(f.saveMemory).toHaveBeenCalledExactlyOnceWith("ada", "");
  expect(await fs.readFile(join(f.root, "agents", "ada", "memory.md"), "utf8")).toBe("");
  await waitFor(() => expect(document.activeElement).toBe(clear));
});

it("shows loading, retries a read error, and retries a save error without losing edits", async () => {
  const f = await fixture();
  const pending = deferred<Awaited<ReturnType<typeof f.readMemory>>>();
  f.readMemory.mockReturnValueOnce(pending.promise);
  f.profile();
  expect(screen.getByText(S.memory.loading)).toBeTruthy();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(S.memory.loadError)).toBeTruthy();
  const user = userEvent.setup();
  await user.click(button(S.common.retry));
  const editor = (await screen.findByRole("textbox", {
    name: S.memory.editor,
  })) as HTMLTextAreaElement;
  expect(editor.value).toBe("Seed");
  fireEvent.change(editor, { target: { value: "Retry edit" } });
  f.saveMemory.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(button(S.memory.save));
  await screen.findByText(S.memory.saveError);
  expect(editor.value).toBe("Retry edit");
  await user.click(button(S.common.retry));
  await screen.findByText(S.memory.saved);
  expect((await f.store.readMemory("ada")).text).toBe("Retry edit");
});

it("keeps the clear confirmation open on failure so it can be retried", async () => {
  const f = await fixture();
  f.profile();
  await screen.findByRole("textbox", { name: S.memory.editor });
  const user = userEvent.setup();
  await user.click(button(S.memory.clear));
  f.saveMemory.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: S.memory.clear }),
  );
  expect(await within(screen.getByRole("dialog")).findByText(S.memory.saveError)).toBeTruthy();
  expect((await f.store.readMemory("ada")).text).toBe("Seed");
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: S.memory.clear }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((await f.store.readMemory("ada")).text).toBe("");
});

it("shows the memory-off hint and edit link without reading memory or rendering an editor", async () => {
  const f = await fixture(false);
  f.profile();
  expect(screen.getByText(S.memory.off)).toBeTruthy();
  expect(screen.getByRole("link", { name: S.memory.edit }).getAttribute("href")).toBe(
    "#/agents/ada/edit",
  );
  expect(screen.queryByRole("textbox", { name: S.memory.editor })).toBeNull();
  expect(f.readMemory).not.toHaveBeenCalled();
  expect(screen.getByText(S.memory.offBadge)).toBeTruthy();
});

it("defaults the builder toggle off and saves it with the categories and seed", async () => {
  const f = await fixture(false);
  history.replaceState(null, "", "#/agents/new");
  render(createElement(App));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: S.builder.templatePicker.blank }));
  fireEvent.change(textbox(S.identity.name), { target: { value: "Memory agent" } });
  await openSection(user, "memory");
  const toggle = screen.getByRole("checkbox", { name: S.memory.enabled });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText(S.memory.privacy)).toBeTruthy();
  expect(screen.getByText(S.memory.seedHint)).toBeTruthy();
  await user.click(toggle);
  await user.click(screen.getByRole("checkbox", { name: S.memory.categories.domain }));
  fireEvent.change(textbox(S.memory.seed), { target: { value: "Starting facts" } });
  await user.click(button(S.builder.save));
  await screen.findByRole("heading", { name: "Memory agent", level: 1 });
  expect((await f.store.get("memory-agent"))?.memory).toMatchObject({
    enabled: true,
    categories: { domain: true },
    seed: "Starting facts",
  });
});

it.each([
  [false, true],
  [true, false],
  [false, false],
])("hides Update memory when enabled=%s and CLI id=%s", async (enabled, cliId) => {
  const f = await fixture(enabled);
  await f.openSession(cliId);
  expect(screen.queryByRole("button", { name: S.memory.update })).toBeNull();
});

it.each(["running", "sending"])("disables Update memory while %s", async (kind) => {
  const f = await fixture();
  const session = await f.session();
  render(
    createElement(SessionChat, {
      session,
      agent: f.agent,
      agentsReady: true,
      error: false,
      sending: kind === "sending",
      turn: { running: kind === "running", text: "" },
      onSend: async () => true,
    }),
  );
  expect(button(S.memory.update).disabled).toBe(true);
});

it("runs a hidden update, disables sending, reloads the notice and announces the result, then allows another update", async () => {
  const f = await fixture();
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const session = await f.openSession();
  const user = userEvent.setup();
  await screen.findByRole("button", { name: S.memory.update });
  fireEvent.change(textbox(S.sessions.message), { target: { value: "Next message" } });
  const events = vi.fn();
  const unsubscribe = window.loom.sessions.onEvent(events);
  await user.click(button(S.memory.update));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  expect(button(S.memory.updating).disabled).toBe(true);
  expect(button(S.memory.updating).getAttribute("aria-busy")).toBe("true");
  expect(button(S.sessions.send).disabled).toBe(true);
  expect(textbox(S.sessions.message).disabled).toBe(true);
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      result: "- A new fact.",
      session_id: "existing-thread",
    }),
  );
  const feed = within(screen.getByRole("log", { name: S.sessions.feed }));
  expect(await feed.findByText(S.memory.outcomes.updated)).toBeTruthy();
  await waitFor(() => expect(button(S.memory.update).disabled).toBe(false));
  expect(
    screen
      .getAllByRole("status")
      .some(
        (node) =>
          node.textContent === S.memory.outcomes.updated &&
          node.getAttribute("aria-live") === "polite",
      ),
  ).toBe(true);
  expect(button(S.sessions.send).disabled).toBe(false);
  expect(events).not.toHaveBeenCalled();
  expect(f.sessions.get.mock.calls.length).toBeGreaterThanOrEqual(2);
  await user.click(button(S.memory.update));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledTimes(2));
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      result: "NOTHING_NEW",
      session_id: "existing-thread",
    }),
  );
  expect(await feed.findByText(S.memory.outcomes.nothing)).toBeTruthy();
  expect((await f.sessionStore.get(session.id)).messages.map((message) => message.role)).toEqual([
    "user",
    "notice",
    "notice",
  ]);
  unsubscribe();
});

it.each([
  "failed",
  "timeout",
  "notConnected",
  "notInstalled",
  "unsupported",
  "storage",
  "busy",
] as const)("shows a safe %s update error and leaves sending available", async (code) => {
  const f = await fixture();
  await f.openSession();
  await screen.findByRole("button", { name: S.memory.update });
  f.sessions.updateMemory.mockResolvedValueOnce({ ok: false, code });
  await userEvent.setup().click(button(S.memory.update));
  expect(
    await screen.findByText(
      code === "busy"
        ? S.memory.busy
        : code === "notConnected" || code === "notInstalled" || code === "unsupported"
          ? S.sessions.errors[code]
          : S.memory.updateError,
    ),
  ).toBeTruthy();
  expect(button(S.memory.update).disabled).toBe(false);
  expect(textbox(S.sessions.message).disabled).toBe(false);
});

it("reveals Update memory after the first normal reply stores a CLI session id", async () => {
  const f = await fixture();
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  await f.openSession(false);
  const user = userEvent.setup();
  expect(screen.queryByRole("button", { name: S.memory.update })).toBeNull();
  fireEvent.change(textbox(S.sessions.message), { target: { value: "First run" } });
  await user.click(button(S.sessions.send));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      result: "Reply",
      session_id: "first-thread",
    }),
  );
  expect(await screen.findByRole("button", { name: S.memory.update })).toBeTruthy();
});

it.each(["Linux x86_64", "Win32"])(
  "shows a prompt truncation hint for large memory on %s",
  async (platform) => {
    const f = await fixture();
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    await f.store.saveMemory("ada", "界\n".repeat(24_000));
    f.profile();
    await screen.findByRole("textbox", { name: S.memory.editor });
    if (platform === "Win32") expect(screen.getByText(S.memory.promptTruncated)).toBeTruthy();
    else expect(screen.queryByText(S.memory.promptTruncated)).toBeNull();
    fireEvent.change(textbox(S.memory.editor), { target: { value: "界".repeat(45_000) } });
    expect(screen.getByText(S.memory.promptTruncated)).toBeTruthy();
  },
);

it("keeps the successful status when reloading the session fails", async () => {
  const f = await fixture();
  await f.openSession();
  await screen.findByRole("button", { name: S.memory.update });
  f.sessions.updateMemory.mockResolvedValueOnce({ ok: true, value: { outcome: "updated" } });
  f.sessions.get.mockResolvedValueOnce({ ok: false, code: "storage" });
  await userEvent.setup().click(button(S.memory.update));
  expect(await screen.findByText(S.memory.outcomes.updated)).toBeTruthy();
  expect(screen.queryByText(S.memory.updateError)).toBeNull();
  expect(button(S.memory.update).disabled).toBe(false);
});

it.each(["success", "failure"])(
  "clears stale memory %s status when sending a new message",
  async (kind) => {
    const f = await fixture();
    const session = await f.session();
    const send = vi.fn(async () => true);
    render(
      createElement(SessionChat, {
        session,
        agent: f.agent,
        agentsReady: true,
        error: false,
        sending: false,
        onSend: send,
      }),
    );
    f.sessions.updateMemory.mockResolvedValueOnce(
      kind === "success"
        ? { ok: true, value: { outcome: "updated" } }
        : { ok: false, code: "failed" },
    );
    const user = userEvent.setup();
    await user.click(button(S.memory.update));
    const status = kind === "success" ? S.memory.outcomes.updated : S.memory.updateError;
    await screen.findByText(status);
    fireEvent.change(textbox(S.sessions.message), { target: { value: "Next" } });
    await user.click(button(S.sessions.send));
    expect(send).toHaveBeenCalledExactlyOnceWith("Next");
    expect(screen.queryByText(status)).toBeNull();
  },
);

it("reports busy after a remount during an update without starting another run", async () => {
  const f = await fixture();
  const session = await f.session();
  vi.spyOn(f.claudeFake.cli, "status").mockResolvedValue({
    installed: true,
    signedIn: true,
    tokenSaved: false,
  });
  const props = {
    session,
    agent: f.agent,
    agentsReady: true,
    error: false,
    sending: false,
    onSend: async () => true,
  };
  const view = render(createElement(SessionChat, props));
  const user = userEvent.setup();
  await user.click(button(S.memory.update));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  view.unmount();
  render(createElement(SessionChat, props));
  await user.click(button(S.memory.update));
  expect(await screen.findByText(S.memory.busy)).toBeTruthy();
  expect(f.sessionSpawn.start).toHaveBeenCalledOnce();
  await act(async () =>
    f.sessionSpawn.line({
      type: "result",
      subtype: "success",
      result: "New fact",
      session_id: "existing-thread",
    }),
  );
  await waitFor(() => expect(f.sessionRunner.busy()).toBe(false));
});

it("guards unsaved memory navigation and clears the guard after saving", async () => {
  await fixture();
  history.replaceState(null, "", "#/agents/ada");
  render(createElement(App));
  const editor = await screen.findByRole("textbox", { name: S.memory.editor });
  fireEvent.change(editor, { target: { value: "Unsaved memory" } });
  const user = userEvent.setup();
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  expect(await screen.findByRole("dialog", { name: S.builder.leaveTitle })).toBeTruthy();
  await user.click(button(S.builder.stay));
  expect((editor as HTMLTextAreaElement).value).toBe("Unsaved memory");
  await user.click(button(S.memory.save));
  await screen.findByText(S.memory.saved);
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await waitFor(() => expect(location.hash).toBe("#/sessions"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  [false, false, true, 0],
  [true, true, true, 0],
  [true, false, true, 1],
  [true, false, false, 0],
] as const)(
  "reloads done only for an on-screen first memory turn: enabled=%s cliId=%s visible=%s",
  async (enabled, cliId, visible, count) => {
    const f = await fixture(enabled);
    const session = await f.openSession(cliId);
    const other = visible ? session : await f.session(false);
    f.sessions.get.mockClear();
    await f.sessionStore.setCliSessionId(other.id, "first-thread");
    await act(async () =>
      f.emitSession({
        type: "done",
        sessionId: other.id,
        message: { id: "reply", role: "agent", text: "Reply", createdAt: new Date().toISOString() },
      }),
    );
    await waitFor(() => expect(f.sessions.get).toHaveBeenCalledTimes(count));
    if (count) {
      await screen.findByRole("button", { name: S.memory.update });
      await act(async () =>
        f.emitSession({
          type: "done",
          sessionId: other.id,
          message: {
            id: "reply2",
            role: "agent",
            text: "Reply again",
            createdAt: new Date().toISOString(),
          },
        }),
      );
      expect(f.sessions.get).toHaveBeenCalledTimes(1);
    }
  },
);

it("announces the update outcome before a pending session reload completes", async () => {
  const f = await fixture();
  const session = await f.openSession();
  await screen.findByRole("button", { name: S.memory.update });
  f.sessions.updateMemory.mockResolvedValueOnce({ ok: true, value: { outcome: "nothing" } });
  const reload = deferred<Awaited<ReturnType<typeof f.sessions.get>>>();
  f.sessions.get.mockReturnValueOnce(reload.promise);
  await userEvent.setup().click(button(S.memory.update));
  expect(await screen.findByText(S.memory.outcomes.nothing)).toBeTruthy();
  await act(async () => reload.resolve({ ok: true, value: session }));
  expect(screen.getByText(S.memory.outcomes.nothing)).toBeTruthy();
});
