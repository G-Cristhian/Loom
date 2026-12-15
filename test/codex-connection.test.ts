// @vitest-environment jsdom
import { createElement, StrictMode } from "react";
import { act, cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { CODEX_INSTALL_URL } from "../src/codex-ipc.js";
import type { CodexStatus } from "../src/codex-bridge.js";
import type { StorageResult } from "../src/storage-result.js";
import { App } from "../ui/src/App";
import { CodexConnection } from "../ui/src/builder/codex-connection";
import { AgentBuilder } from "../ui/src/agent-builder";
import { AgentEdit } from "../ui/src/agent-edit";
import { deferred, readJson, savedAgent } from "./agent-fixtures.js";
import { privateOutput } from "./codex-fixtures.js";
import { button, installFakeBridge, section, select } from "./fake-bridge.js";

const text = S.backend.codex;
const disconnected = { installed: true, signedIn: false };
const connected = { installed: true, signedIn: true, method: "chatgpt" } as const;
const backend = { id: "codex", model: "gpt-5-codex", authMethod: "cli" } as const;
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => { bridge = await installFakeBridge(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); history.replaceState(null, "", "#/"); });
function status(value: CodexStatus) { bridge.codex.status.mockResolvedValue({ ok: true, value }); }
async function openConnection(value?: CodexStatus) {
  if (value) status(value);
  const user = userEvent.setup();
  render(createElement(CodexConnection));
  await waitFor(() => expect(button(text.recheck).disabled).toBe(false));
  return user;
}
const confirmButton = (name: string) => within(screen.getByRole("dialog", { name: text.disconnectTitle })).getByRole("button", { name });

it("shows Checking and disables actions until status arrives", async () => {
  const pending = deferred<StorageResult<CodexStatus>>();
  bridge.codex.status.mockReturnValueOnce(pending.promise);
  render(createElement(CodexConnection));
  expect(screen.getByRole("status").textContent).toBe(text.checking);
  expect(button(text.recheck).disabled).toBe(true);
  await act(async () => pending.resolve({ ok: true, value: connected }));
  expect(screen.getByRole("status").textContent).toBe(text.chatgptConnected);
  expect(button(text.recheck).disabled).toBe(false);
});

it.each([
  [{ installed: false, signedIn: false }, text.notInstalled],
  [connected, text.chatgptConnected],
  [{ installed: true, signedIn: true, method: "apiKey" }, text.apiKeyConnected],
  [{ installed: true, signedIn: true }, text.connected],
  [disconnected, text.disconnected],
] as const)("renders status %j", async (value, message) => {
  await openConnection(value);
  expect(screen.getByRole("status").textContent).toBe(message);
  expect(bridge.codex.status).toHaveBeenCalledOnce();
  expect(button(text.recheck).disabled).toBe(false);
  expect(!!screen.queryByRole("button", { name: text.install })).toBe(!value.installed);
  expect(!!screen.queryByRole("button", { name: text.login })).toBe(value.installed && !value.signedIn);
  expect(!!screen.queryByRole("button", { name: text.disconnect })).toBe(value.signedIn);
});

it("opens fixed install instructions and rechecks after opening and on Recheck", async () => {
  const user = await openConnection({ installed: false, signedIn: false });
  await user.click(button(text.install));
  expect(bridge.codex.openInstallGuide).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.external.openExternal).toHaveBeenCalledExactlyOnceWith(CODEX_INSTALL_URL);
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  status(disconnected);
  await user.click(button(text.recheck));
  expect(screen.getByRole("status").textContent).toBe(text.disconnected);
  expect(bridge.codex.status).toHaveBeenCalledTimes(3);
});

it.each([true, false])("rechecks after browser sign-in succeeds: %s", async (success) => {
  const user = await openConnection();
  await user.click(button(text.login));
  expect(bridge.codex.login).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByRole("status").textContent).toBe(text.signingIn);
  expect(button(text.cancel).disabled).toBe(false);
  expect(button(text.recheck).disabled).toBe(true);
  status(success ? connected : disconnected);
  await act(async () => { bridge.codexFake.child.emit("close", success ? 0 : 1); });
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("status").textContent).toBe(success ? text.chatgptConnected : text.disconnected);
  if (!success) expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([text.loginError]);
});

it("cancels browser sign-in, shows the cancellation once and rechecks", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  await user.click(button(text.cancel));
  await screen.findByText(text.loginCancelled);
  expect(bridge.codex.cancelLogin).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.codexFake.child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(button(text.login).disabled).toBe(false);
});

it("accepts sign-in that completes just after Cancel", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  status(connected);
  vi.mocked(bridge.codexFake.child.kill).mockImplementationOnce(() => {
    queueMicrotask(() => bridge.codexFake.child.emit("close", 0));
    return true;
  });
  await user.click(button(text.cancel));
  await screen.findByText(text.chatgptConnected);
  expect(bridge.codex.cancelLogin).toHaveBeenCalledOnce();
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("allows retry after a Cancel transport failure and rechecks", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  bridge.codex.cancelLogin.mockRejectedValueOnce(new Error(privateOutput));
  await user.click(button(text.cancel));
  expect(screen.getByRole("alert").textContent).toBe(text.loginError);
  expect(button(text.cancel).disabled).toBe(false);
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  await user.click(button(text.cancel));
  await screen.findByText(text.loginCancelled);
  expect(bridge.codex.status).toHaveBeenCalledTimes(3);
});

it.each([true, false])("unmount cancels only a running sign-in: %s", async (running) => {
  const user = await openConnection();
  if (running) await user.click(button(text.login));
  await act(async () => { cleanup(); });
  expect(bridge.codex.cancelLogin).toHaveBeenCalledTimes(running ? 1 : 0);
  expect(bridge.codex.status).toHaveBeenCalledOnce();
});

it("confirms that Disconnect signs out this computer and terminal before logout", async () => {
  const user = await openConnection(connected);
  await user.click(button(text.disconnect));
  expect(screen.getByText(text.disconnectDescription)).toBeTruthy();
  expect(bridge.codex.logout).not.toHaveBeenCalled();
  bridge.codexFake.execute.mockImplementation((_command, _args, _options, callback) => {
    callback(null, "", privateOutput);
    return { stdin: null };
  });
  status(disconnected);
  await user.click(confirmButton(text.disconnect));
  await screen.findByText(text.disconnected);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.codex.logout).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.codexFake.execute).toHaveBeenCalledWith("/fake/bin/codex", ["logout"], expect.any(Object), expect.any(Function));
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
});

it.each(["cancel", "close", "escape"])("dismisses the Disconnect dialog with %s without signing out", async (action) => {
  const user = await openConnection(connected);
  await user.click(button(text.disconnect));
  if (action === "escape") await user.keyboard("{Escape}");
  else await user.click(confirmButton(action === "cancel" ? text.cancel : S.common.close));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.codex.logout).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe(text.chatgptConnected);
});

it("disables actions during logout and shows a safe failure once after rechecking", async () => {
  const user = await openConnection(connected);
  const pending = deferred<StorageResult<void>>();
  bridge.codex.logout.mockReturnValueOnce(pending.promise);
  await user.click(button(text.disconnect));
  await user.click(confirmButton(text.disconnect));
  expect(button(text.disconnect).disabled).toBe(true);
  expect(button(text.recheck).disabled).toBe(true);
  await act(async () => pending.reject(new Error(privateOutput)));
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([text.logoutError]);
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  expect(button(text.disconnect).disabled).toBe(false);
  await user.click(button(text.recheck));
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["status", "install", "login"])("shows %s transport errors once without logging or rendering output", async (action) => {
  const log = vi.spyOn(console, "error");
  let message: string;
  if (action === "status") {
    bridge.codex.status.mockRejectedValueOnce(new Error(privateOutput));
    await openConnection();
    message = text.statusError;
  } else if (action === "install") {
    const user = await openConnection({ installed: false, signedIn: false });
    bridge.external.openExternal.mockRejectedValueOnce(new Error(privateOutput));
    await user.click(button(text.install));
    message = text.installError;
    expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  } else {
    const user = await openConnection();
    bridge.codex.login.mockRejectedValueOnce(new Error(privateOutput));
    bridge.codex.status.mockRejectedValueOnce(new Error(privateOutput));
    await user.click(button(text.login));
    message = text.loginError;
    expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  }
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([message]);
  expect(document.body.textContent).not.toContain(privateOutput);
  expect(log).not.toHaveBeenCalled();
  await userEvent.setup().click(button(text.recheck));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("checks on every Backend tab mount and hides keys only for CLI backends", async () => {
  const user = userEvent.setup();
  render(createElement(AgentBuilder, { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange: vi.fn() }));
  expect(bridge.codex.status).not.toHaveBeenCalled();
  await user.click(section("backend"));
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.selectOptions(select(S.backend.picker), "codex");
  await screen.findByText(text.disconnected);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  expect(screen.getByText(text.hint)).toBeTruthy();
  expect(bridge.codex.status).toHaveBeenCalledOnce();
  await user.click(section("identity"));
  await user.click(section("backend"));
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  await user.selectOptions(select(S.backend.picker), "gpt");
  expect(screen.getByLabelText(S.backend.apiKey)).toBeTruthy();
  expect(screen.getByText(S.backend.hint)).toBeTruthy();
  await user.selectOptions(select(S.backend.picker), "codex");
  expect(bridge.codex.status).toHaveBeenCalledTimes(3);
});

it.each(["builder", "edit"])("connection actions never dirty the %s form or write credentials", async (form) => {
  const onDirtyChange = vi.fn();
  const props = { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange };
  const user = userEvent.setup();
  if (form === "builder") {
    render(createElement(AgentBuilder, props));
    await user.click(section("backend"));
    await user.selectOptions(select(S.backend.picker), "codex");
  } else render(createElement(AgentEdit, { ...props, agent: savedAgent({ backend }) }));
  await screen.findByText(text.disconnected);
  onDirtyChange.mockClear();
  const write = vi.spyOn(Storage.prototype, "setItem");
  await user.click(button(text.recheck));
  await user.click(button(text.login));
  await user.click(within(screen.getByRole("region", { name: text.connection })).getByRole("button", { name: text.cancel }));
  await screen.findByText(text.loginCancelled);
  await user.click(button(text.login));
  status(connected);
  await act(async () => { bridge.codexFake.child.emit("close", 0); });
  await user.click(button(text.disconnect));
  await user.click(confirmButton(text.cancel));
  await user.click(button(text.disconnect));
  bridge.codex.logout.mockResolvedValueOnce({ ok: true, value: undefined });
  status(disconnected);
  await user.click(confirmButton(text.disconnect));
  expect(onDirtyChange).not.toHaveBeenCalled();
  expect(props.onSave).not.toHaveBeenCalled();
  expect(bridge.save).not.toHaveBeenCalled();
  for (const method of Object.values(bridge.keychain)) expect(method).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("preserves a Codex agent's saved key and clears a GPT key typed before switching back", async () => {
  bridge = await installFakeBridge([savedAgent({ backend, hasApiKey: true })]);
  const user = userEvent.setup();
  history.replaceState(null, "", "#/agents/ada/edit");
  render(createElement(App));
  await screen.findByText(text.disconnected);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.selectOptions(select(S.backend.picker), "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "new-fixture-api-key");
  await user.selectOptions(select(S.backend.picker), "codex");
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.click(button(S.edit.save));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  await act(async () => { await bridge.save.mock.results[0].value; });
  expect(bridge.save.mock.calls[0][1]).toBeUndefined();
  expect(bridge.keychain.set).toHaveBeenCalledTimes(1);
  expect(bridge.keychain.delete).not.toHaveBeenCalled();
  expect(await bridge.keychain.get("ada")).toBe("saved-test-key");
  expect(await readJson(bridge.root, "ada", "backend.json")).toEqual({ ...backend, apiKey: "keychain" });
});

it("ignores an earlier StrictMode mount's status after sign-in", async () => {
  const pending = deferred<StorageResult<CodexStatus>>();
  bridge.codex.status.mockReturnValueOnce(pending.promise);
  const user = userEvent.setup();
  render(createElement(StrictMode, null, createElement(CodexConnection)));
  await screen.findByText(text.disconnected);
  await user.click(button(text.login));
  status(connected);
  await act(async () => { bridge.codexFake.child.emit("close", 0); });
  await screen.findByText(text.chatgptConnected);
  await act(async () => pending.resolve({ ok: true, value: disconnected }));
  expect(screen.getByRole("status").textContent).toBe(text.chatgptConnected);
});
