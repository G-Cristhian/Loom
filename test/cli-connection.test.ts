// @vitest-environment jsdom
import { createElement, StrictMode } from "react";
import { act, cleanup, render, renderHook, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { BACKENDS, backendFor } from "../src/agents/agent-data.js";
import { CLAUDE_INSTALL_URL } from "../src/claude-ipc.js";
import { CODEX_INSTALL_URL } from "../src/codex-ipc.js";
import type { ClaudeStatus } from "../src/claude-bridge.js";
import type { CodexStatus } from "../src/codex-bridge.js";
import type { StorageResult } from "../src/storage-result.js";
import { ClaudeConnection } from "../ui/src/builder/claude-connection";
import { CodexConnection } from "../ui/src/builder/codex-connection";
import { useCliConnection } from "../ui/src/builder/use-cli-connection";
import { claudeCli } from "../ui/src/lib/claude-cli";
import { codexCli } from "../ui/src/lib/codex-cli";
import { AgentBuilder } from "../ui/src/agent-builder";
import { AgentEdit } from "../ui/src/agent-edit";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { fakeToken, privateOutput } from "./cli-fixtures.js";
import { button, installFakeBridge, pickBackend } from "./fake-bridge.js";

const text = S.backend.cli;
const backends = [
  {
    id: "claude",
    Panel: ClaudeConnection,
    client: claudeCli,
    connectedText: S.backend.claude.connected,
    installUrl: CLAUDE_INSTALL_URL,
  },
  {
    id: "codex",
    Panel: CodexConnection,
    client: codexCli,
    connectedText: S.backend.codex.chatgptConnected,
    installUrl: CODEX_INSTALL_URL,
  },
] as const;
type Backend = (typeof backends)[number];
type Status = ClaudeStatus & CodexStatus;
const disconnected: Status = { installed: true, signedIn: false, tokenSaved: false };
const connected: Status = { installed: true, signedIn: true, tokenSaved: false, method: "chatgpt" };
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => {
  bridge = await installFakeBridge();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
function status(id: Backend["id"], value: Status) {
  bridge[id].status.mockResolvedValue({ ok: true, value });
}
async function openConnection(backend: Backend, value?: Status) {
  if (value) status(backend.id, value);
  const user = userEvent.setup();
  render(createElement(backend.Panel));
  await waitFor(() => expect(button(text.recheck).disabled).toBe(false));
  return user;
}

it.each(backends)(
  "$id shows Checking and disables actions until status arrives",
  async ({ id, Panel, connectedText }) => {
    const pending = deferred<StorageResult<Status>>();
    bridge[id].status.mockReturnValueOnce(pending.promise);
    render(createElement(Panel));
    expect(screen.getByRole("status").textContent).toBe(S.backend[id].checking);
    expect(button(text.recheck).disabled).toBe(true);
    await act(async () => pending.resolve({ ok: true, value: connected }));
    expect(screen.getByRole("status").textContent).toBe(connectedText);
    expect(button(text.recheck).disabled).toBe(false);
  },
);

it.each(backends)(
  "$id opens fixed install instructions without rechecking until Recheck is clicked",
  async (backend) => {
    const { id, installUrl } = backend;
    const user = await openConnection(backend, { ...disconnected, installed: false });
    await user.click(button(text.install));
    expect(bridge[id].openInstallGuide).toHaveBeenCalledExactlyOnceWith();
    expect(bridge.external.openExternal).toHaveBeenCalledExactlyOnceWith(installUrl);
    expect(bridge[id].status).toHaveBeenCalledOnce();
    status(id, disconnected);
    await user.click(button(text.recheck));
    expect(screen.getByRole("status").textContent).toBe(text.disconnected);
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
  },
);

it.each(backends.flatMap((backend) => [true, false].map((success) => ({ ...backend, success }))))(
  "$id rechecks after browser sign-in succeeds: $success",
  async (backend) => {
    const { id, success, connectedText } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    expect(bridge[id].login).toHaveBeenCalledExactlyOnceWith();
    expect(screen.getByRole("status").textContent).toBe(text.signingIn);
    expect(button(text.cancel).disabled).toBe(false);
    expect(button(text.recheck).disabled).toBe(true);
    if (id === "claude") {
      expect(button(S.backend.claude.connect).disabled).toBe(true);
      expect((screen.getByLabelText(S.backend.claude.token) as HTMLInputElement).disabled).toBe(
        true,
      );
    }
    status(id, success ? connected : disconnected);
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", success ? 0 : 1);
    });
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status").textContent).toBe(
      success ? connectedText : text.disconnected,
    );
    if (!success)
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
        S.backend[id].loginError,
      ]);
  },
);

it.each(backends)("$id cancels sign-in, shows cancellation once and rechecks", async (backend) => {
  const { id } = backend;
  const user = await openConnection(backend);
  await user.click(button(S.backend[id].login));
  await user.click(button(text.cancel));
  await screen.findByText(text.loginCancelled);
  expect(bridge[id].cancelLogin).toHaveBeenCalledExactlyOnceWith();
  expect(bridge[`${id}Fake`].child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(bridge[id].status).toHaveBeenCalledTimes(2);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(button(S.backend[id].login).disabled).toBe(false);
});

it.each(backends)(
  "$id shows no cancellation error while sign-in is pending or if it succeeds after Cancel",
  async (backend) => {
    const { id, connectedText } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    const { child } = bridge[`${id}Fake`];
    vi.mocked(child.kill).mockReturnValueOnce(true);
    await user.click(button(text.cancel));
    expect(button(text.cancel).disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    status(id, connected);
    await act(async () => {
      child.emit("close", 0);
    });
    await screen.findByText(connectedText);
    expect(bridge[id].cancelLogin).toHaveBeenCalledOnce();
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(text.loginCancelled)).toBeNull();
  },
);

it.each(backends)(
  "$id accepts sign-in that closes successfully on the tick after Cancel",
  async (backend) => {
    const { id, connectedText } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    status(id, connected);
    const { child } = bridge[`${id}Fake`];
    vi.mocked(child.kill).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit("close", 0));
      return true;
    });
    await user.click(button(text.cancel));
    await screen.findByText(connectedText);
    expect(bridge[id].cancelLogin).toHaveBeenCalledOnce();
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it.each(backends)(
  "$id allows retry after Cancel fails and only the login completion rechecks",
  async (backend) => {
    const { id } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    bridge[id].cancelLogin.mockRejectedValueOnce(new Error(privateOutput));
    await user.click(button(text.cancel));
    expect(screen.getByRole("alert").textContent).toBe(S.backend[id].loginError);
    expect(button(text.cancel).disabled).toBe(false);
    expect(bridge[id].status).toHaveBeenCalledOnce();
    await user.click(button(text.cancel));
    await screen.findByText(text.loginCancelled);
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
  },
);

it.each(backends)(
  "$id rechecks once after a failed cancel and the running login's completion",
  async (backend) => {
    const { id } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    bridge[id].cancelLogin.mockResolvedValueOnce({ ok: false, code: "storage" });
    await user.click(button(text.cancel));
    expect(screen.getByRole("alert").textContent).toBe(S.backend[id].loginError);
    expect(bridge[id].status).toHaveBeenCalledOnce();
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 1);
    });
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      S.backend[id].loginError,
    ]);
  },
);

it.each(backends)(
  "$id shows a cancel failure during the login's recheck without starting another check",
  async (backend) => {
    const { id } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    const cancellation = deferred<StorageResult<void>>();
    bridge[id].cancelLogin.mockReturnValueOnce(cancellation.promise);
    await user.click(button(text.cancel));
    const checking = deferred<StorageResult<Status>>();
    bridge[id].status.mockReturnValueOnce(checking.promise);
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 1);
    });
    await act(async () => cancellation.reject(new Error(privateOutput)));
    expect(screen.getByRole("alert").textContent).toBe(S.backend[id].loginError);
    await act(async () => checking.resolve({ ok: true, value: disconnected }));
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
  },
);

it.each(backends)(
  "$id ignores an older cancellation failure once a new login is running",
  async (backend) => {
    const { id } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    const cancellation = deferred<StorageResult<void>>();
    bridge[id].cancelLogin.mockReturnValueOnce(cancellation.promise);
    await user.click(button(text.cancel));
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 1);
    });
    await user.click(button(S.backend[id].login));
    await act(async () => cancellation.reject(new Error(privateOutput)));
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 0);
    });
    expect(bridge[id].status).toHaveBeenCalledTimes(3);
  },
);

it.each(backends.flatMap((backend) => [true, false].map((running) => ({ ...backend, running }))))(
  "$id unmount cancels only a running sign-in: $running",
  async (backend) => {
    const { id, running } = backend;
    const user = await openConnection(backend);
    if (running) await user.click(button(S.backend[id].login));
    await act(async () => {
      cleanup();
    });
    expect(bridge[id].cancelLogin).toHaveBeenCalledTimes(running ? 1 : 0);
    expect(bridge[id].status).toHaveBeenCalledOnce();
  },
);

it.each(backends)(
  "$id ignores an earlier StrictMode mount's status after sign-in",
  async (backend) => {
    const { id, Panel, connectedText } = backend;
    const pending = deferred<StorageResult<Status>>();
    bridge[id].status.mockReturnValueOnce(pending.promise);
    const user = userEvent.setup();
    render(createElement(StrictMode, null, createElement(Panel)));
    await screen.findByText(text.disconnected);
    expect(bridge[id].cancelLogin).not.toHaveBeenCalled();
    await user.click(button(S.backend[id].login));
    status(id, connected);
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 0);
    });
    await screen.findByText(connectedText);
    await act(async () => pending.resolve({ ok: true, value: disconnected }));
    expect(screen.getByRole("status").textContent).toBe(connectedText);
  },
);

it.each(backends)(
  "$id does not cancel a completed login while its status recheck is pending",
  async (backend) => {
    const { id } = backend;
    const user = await openConnection(backend);
    await user.click(button(S.backend[id].login));
    const pending = deferred<StorageResult<Status>>();
    bridge[id].status.mockReturnValueOnce(pending.promise);
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 0);
    });
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    await act(async () => {
      cleanup();
      pending.resolve({ ok: true, value: connected });
    });
    expect(bridge[id].cancelLogin).not.toHaveBeenCalled();
  },
);

it.each(
  backends.flatMap((backend) =>
    ["status", "install", "login"].map((action) => ({ ...backend, action })),
  ),
)(
  "$id shows $action transport errors once without exposing output and allows Recheck to recover",
  async (backend) => {
    const { id, action } = backend;
    const log = vi.spyOn(console, "error");
    let message: string;
    if (action === "status") {
      bridge[id].status.mockRejectedValueOnce(new Error(privateOutput));
      await openConnection(backend);
      message = text.statusError;
      expect(screen.getByRole("status").textContent).toBe("");
    } else if (action === "install") {
      const user = await openConnection(backend, { ...disconnected, installed: false });
      bridge.external.openExternal.mockRejectedValueOnce(new Error(privateOutput));
      await user.click(button(text.install));
      message = text.installError;
      expect(bridge[id].status).toHaveBeenCalledOnce();
      expect(button(text.install).disabled).toBe(false);
    } else {
      const user = await openConnection(backend);
      bridge[id].login.mockRejectedValueOnce(new Error(privateOutput));
      bridge[id].status.mockRejectedValueOnce(new Error(privateOutput));
      await user.click(button(S.backend[id].login));
      message = S.backend[id].loginError;
      expect(bridge[id].status).toHaveBeenCalledTimes(2);
    }
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([message]);
    expect(document.body.textContent).not.toContain(privateOutput);
    expect(log).not.toHaveBeenCalled();
    status(id, disconnected);
    await userEvent.setup().click(button(text.recheck));
    await screen.findByText(text.disconnected);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it.each(backends)(
  "$id checks the connection each time its provider is chosen and hides the API key field only for CLI backends",
  async ({ id }) => {
    const user = userEvent.setup();
    render(
      createElement(AgentBuilder, { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange: vi.fn() }),
    );
    expect(bridge[id].status).toHaveBeenCalledTimes(id === "claude" ? 1 : 0);
    if (id === "codex") await pickBackend(user, id);
    await screen.findByText(text.disconnected);
    expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
    expect(screen.getByText(S.backend[id].hint)).toBeTruthy();
    expect(bridge[id].status).toHaveBeenCalledOnce();
    await pickBackend(user, id === "claude" ? "codex" : "claude");
    expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
    await pickBackend(user, "gpt");
    expect(screen.getByLabelText(S.backend.apiKey)).toBeTruthy();
    expect(screen.getByText(S.backend.hint)).toBeTruthy();
    await pickBackend(user, id);
    await screen.findByText(text.disconnected);
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  },
);

it.each(backends.flatMap((backend) => ["builder", "edit"].map((form) => ({ ...backend, form }))))(
  "$id connection actions never dirty the $form form or save the agent",
  async ({ id, form }) => {
    const props = { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange: vi.fn() };
    const user = userEvent.setup();
    if (form === "builder") {
      render(createElement(AgentBuilder, props));
      if (id === "codex") await pickBackend(user, id);
    } else
      render(
        createElement(AgentEdit, {
          ...props,
          agent: savedAgent({ backend: backendFor(id, BACKENDS[id].models[0].id) }),
        }),
      );
    await screen.findByText(text.disconnected);
    props.onDirtyChange.mockClear();
    const write = vi.spyOn(Storage.prototype, "setItem");
    await user.click(button(text.recheck));
    await user.click(button(S.backend[id].login));
    await user.click(
      within(screen.getByRole("region", { name: text.connection })).getByRole("button", {
        name: text.cancel,
      }),
    );
    await screen.findByText(text.loginCancelled);
    if (id === "claude") {
      await user.type(screen.getByLabelText(S.backend.claude.token), fakeToken);
      await user.click(button(S.backend.claude.connect));
      await screen.findByText(S.backend.claude.tokenConnected);
      await user.click(button(S.backend.claude.removeToken));
      await screen.findByText(text.disconnected);
    } else {
      await user.click(button(S.backend.codex.login));
      status(id, connected);
      await act(async () => {
        bridge.codexFake.child.emit("close", 0);
      });
      const confirmButton = (name: string) =>
        within(screen.getByRole("dialog")).getByRole("button", { name });
      await user.click(button(S.backend.codex.disconnect));
      await user.click(confirmButton(text.cancel));
      await user.click(button(S.backend.codex.disconnect));
      bridge.codex.logout.mockResolvedValueOnce({ ok: true, value: undefined });
      status(id, disconnected);
      await user.click(confirmButton(S.backend.codex.disconnect));
      for (const method of Object.values(bridge.keychain)) expect(method).not.toHaveBeenCalled();
    }
    expect(props.onDirtyChange).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(bridge.save).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  },
);

it.each(backends)(
  "$id double-click starts only one action before React renders",
  async ({ id, client }) => {
    const { result } = renderHook(() =>
      useCliConnection<ClaudeStatus | CodexStatus>({
        status: client.status,
        cancelLogin: client.cancelLogin,
        calls: { login: client.login, install: client.openInstallGuide },
        messages: { login: S.backend[id].loginError },
      }),
    );
    await waitFor(() => expect(result.current.busy).toBeNull());
    let completion: Promise<boolean | undefined>;
    act(() => {
      completion = result.current.run("login");
      void result.current.run("login");
    });
    expect(bridge[id].login).toHaveBeenCalledOnce();
    expect(bridge[`${id}Fake`].start).toHaveBeenCalledOnce();
    await act(async () => {
      bridge[`${id}Fake`].child.emit("close", 0);
      await completion;
    });
    expect(bridge[id].status).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBeNull();
  },
);
