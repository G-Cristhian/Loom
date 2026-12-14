// @vitest-environment jsdom
import { createElement, StrictMode } from "react";
import { act, cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import type { ClaudeStatus } from "../src/claude-bridge.js";
import type { StorageResult } from "../src/storage-result.js";
import { App } from "../ui/src/App";
import { ClaudeConnection } from "../ui/src/builder/claude-connection";
import { AgentBuilder } from "../ui/src/agent-builder";
import { AgentEdit } from "../ui/src/agent-edit";
import { deferred, readJson, savedAgent } from "./agent-fixtures.js";
import { fakeToken, tokenAccount } from "./claude-fixtures.js";
import { installFakeBridge, select } from "./fake-bridge.js";

const text = S.backend.claude;
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => { bridge = await installFakeBridge(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); history.replaceState(null, "", "#/"); });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const tokenInput = () => screen.getByLabelText(text.token) as HTMLInputElement;
const tab = (name: keyof typeof S.builder.sections) => screen.getByRole("tab", { name: S.builder.sections[name] });
function status(value: ClaudeStatus) { bridge.claude.status.mockResolvedValue({ ok: true, value }); }
async function openConnection() {
  const user = userEvent.setup();
  render(createElement(ClaudeConnection));
  await screen.findByText(text.disconnected);
  return user;
}

it("shows Checking and disables actions until the status arrives", async () => {
  const pending = deferred<StorageResult<ClaudeStatus>>();
  bridge.claude.status.mockReturnValueOnce(pending.promise);
  render(createElement(ClaudeConnection));
  expect(screen.getByRole("status").textContent).toBe(text.checking);
  expect(button(text.recheck).disabled).toBe(true);
  await act(async () => pending.resolve({ ok: true, value: { installed: true, signedIn: true, tokenSaved: false } }));
  expect(screen.getByRole("status").textContent).toBe(text.connected);
});

it.each([
  [{ installed: false, signedIn: false, tokenSaved: false }, text.notInstalled],
  [{ installed: false, signedIn: false, tokenSaved: true }, text.notInstalled],
  [{ installed: true, signedIn: true, tokenSaved: false }, text.connected],
  [{ installed: true, signedIn: true, tokenSaved: true }, text.connected],
  [{ installed: true, signedIn: false, tokenSaved: true }, text.tokenConnected],
  [{ installed: true, signedIn: false, tokenSaved: false }, text.disconnected],
] as const)("renders status %j", async (value, message) => {
  status(value);
  render(createElement(ClaudeConnection));
  await screen.findByText(message);
  expect(bridge.claude.status).toHaveBeenCalledOnce();
  expect(button(text.recheck).disabled).toBe(false);
  expect(!!screen.queryByRole("button", { name: text.install })).toBe(!value.installed);
  expect(!!screen.queryByRole("button", { name: text.login })).toBe(value.installed && !value.signedIn && !value.tokenSaved);
  expect(!!screen.queryByRole("button", { name: text.removeToken })).toBe(value.installed && !value.signedIn && value.tokenSaved);
  expect(!!screen.queryByText(text.tokenUnchecked)).toBe(value.installed && !value.signedIn && value.tokenSaved);
});

it("opens install instructions and rechecks without accepting a renderer URL", async () => {
  status({ installed: false, signedIn: false, tokenSaved: false });
  const user = userEvent.setup();
  render(createElement(ClaudeConnection));
  await screen.findByText(text.notInstalled);
  await user.click(button(text.install));
  expect(bridge.claude.openInstallGuide).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.external.openExternal).toHaveBeenCalledExactlyOnceWith("https://docs.claude.com/en/docs/claude-code/setup");
  status({ installed: true, signedIn: false, tokenSaved: false });
  await user.click(button(text.recheck));
  await screen.findByText(text.disconnected);
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
});

it.each([true, false])("rechecks after browser sign-in succeeds: %s", async (success) => {
  const user = await openConnection();
  await user.click(button(text.login));
  expect(bridge.claude.login).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByRole("status").textContent).toBe(text.signingIn);
  expect(button(text.cancel).disabled).toBe(false);
  expect(button(text.recheck).disabled).toBe(true);
  expect(button(text.connect).disabled).toBe(true);
  expect(tokenInput().disabled).toBe(true);
  status({ installed: true, signedIn: success, tokenSaved: false });
  await act(async () => { bridge.claudeFake.child.emit("close", success ? 0 : 1); });
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("status").textContent).toBe(success ? text.connected : text.disconnected);
  if (!success) expect(screen.getByRole("alert").textContent).toBe(text.loginError);
});

it("cancels a browser login, displays the cancellation and rechecks", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  await user.click(button(text.cancel));
  await screen.findByText(text.loginCancelled);
  expect(bridge.claude.cancelLogin).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.claudeFake.child.kill).toHaveBeenCalledWith("SIGKILL");
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  expect(button(text.login).disabled).toBe(false);
});

it("cleans up a pending browser login when the connection view closes", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  await act(async () => { cleanup(); });
  expect(bridge.claude.cancelLogin).toHaveBeenCalledOnce();
});

it("saves the token only through saveToken, rechecks, removes it and clears the input", async () => {
  const user = await openConnection();
  const write = vi.spyOn(Storage.prototype, "setItem");
  expect(tokenInput().type).toBe("password");
  expect(tokenInput().autocomplete).toBe("off");
  expect(screen.getByText(text.tokenHint)).toBeTruthy();
  expect(button(text.connect).disabled).toBe(true);
  await user.type(tokenInput(), fakeToken);
  await user.click(button(text.connect));
  await screen.findByText(text.tokenConnected);
  expect(bridge.claude.saveToken).toHaveBeenCalledExactlyOnceWith(fakeToken);
  expect(bridge.claudeFake.keychain.set).toHaveBeenCalledWith(tokenAccount, fakeToken);
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  expect(bridge.claudeFake.start).not.toHaveBeenCalled();
  expect(JSON.stringify(bridge.claudeFake.execute.mock.calls)).not.toContain(fakeToken);
  expect(bridge.save).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await user.click(button(text.removeToken));
  await screen.findByText(text.disconnected);
  expect(bridge.claude.removeToken).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.claude.status).toHaveBeenCalledTimes(3);
  expect(tokenInput().value).toBe("");
});

it.each(["invalid", "storage"])("shows a safe %s token error and preserves the input for retry", async (kind) => {
  const log = vi.spyOn(console, "error");
  const user = await openConnection();
  if (kind === "storage") bridge.claudeFake.keychain.set.mockRejectedValueOnce(new Error(fakeToken));
  const input = kind === "invalid" ? "not-a-token" : fakeToken;
  await user.type(tokenInput(), input);
  await user.click(button(text.connect));
  expect(screen.getByRole("alert").textContent).toBe(kind === "invalid" ? text.invalidToken : text.storageError);
  expect(tokenInput().value).toBe(input);
  expect(button(text.connect).disabled).toBe(false);
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  expect(log).not.toHaveBeenCalled();
});

it("disables all connection actions during a token save", async () => {
  const user = await openConnection();
  const pending = deferred<StorageResult<void>>();
  bridge.claude.saveToken.mockReturnValueOnce(pending.promise);
  await user.type(tokenInput(), fakeToken);
  await user.click(button(text.connect));
  for (const name of [text.connect, text.login, text.recheck]) expect(button(name).disabled).toBe(true);
  expect(tokenInput().disabled).toBe(true);
  await user.click(button(text.connect));
  expect(bridge.claude.saveToken).toHaveBeenCalledOnce();
  await act(async () => pending.resolve({ ok: true, value: undefined }));
  expect(tokenInput().value).toBe("");
});

it("shows keychain errors on removal and allows retry", async () => {
  await bridge.claudeFake.cli.saveToken(fakeToken);
  const user = userEvent.setup();
  render(createElement(ClaudeConnection));
  await screen.findByText(text.tokenConnected);
  bridge.claudeFake.keychain.delete.mockRejectedValueOnce(new Error(fakeToken));
  await user.click(button(text.removeToken));
  expect(screen.getByRole("alert").textContent).toBe(text.storageError);
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  await user.click(button(text.removeToken));
  await screen.findByText(text.disconnected);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows a safe transport error and lets Recheck recover", async () => {
  bridge.claude.status.mockRejectedValueOnce(new Error(fakeToken));
  const user = userEvent.setup();
  render(createElement(ClaudeConnection));
  await waitFor(() => expect(button(text.recheck).disabled).toBe(false));
  expect(screen.getByRole("alert").textContent).toBe(text.statusError);
  await user.click(button(text.recheck));
  await screen.findByText(text.disconnected);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("checks on each showing of the builder Backend tab and when selecting Claude", async () => {
  const user = userEvent.setup();
  render(createElement(AgentBuilder, { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange: vi.fn() }));
  expect(bridge.claude.status).not.toHaveBeenCalled();
  await user.click(tab("backend"));
  await screen.findByText(text.disconnected);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  expect(screen.getByText(text.hint)).toBeTruthy();
  await user.click(tab("identity"));
  await user.click(tab("backend"));
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
  await user.selectOptions(select(S.backend.picker), "codex");
  expect(screen.getByLabelText(S.backend.apiKey)).toBeTruthy();
  expect(screen.getByText(S.backend.hint)).toBeTruthy();
  await user.selectOptions(select(S.backend.picker), "gpt");
  expect(screen.getByLabelText(S.backend.apiKey)).toBeTruthy();
  await user.selectOptions(select(S.backend.picker), "claude");
  await screen.findByText(text.disconnected);
  expect(bridge.claude.status).toHaveBeenCalledTimes(3);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
});

it.each(["builder", "edit"])("connection actions and token input never dirty the %s form", async (form) => {
  const onDirtyChange = vi.fn();
  const props = { onSave: vi.fn(), onExit: vi.fn(), onDirtyChange };
  const user = userEvent.setup();
  if (form === "builder") {
    render(createElement(AgentBuilder, props));
    await user.click(tab("backend"));
  } else render(createElement(AgentEdit, { ...props, agent: savedAgent() }));
  await screen.findByText(text.disconnected);
  await user.click(button(text.recheck));
  await user.click(button(text.login));
  await user.click(within(screen.getByRole("region", { name: text.connection })).getByRole("button", { name: text.cancel }));
  await screen.findByText(text.loginCancelled);
  await user.type(tokenInput(), fakeToken);
  await user.click(button(text.connect));
  await screen.findByText(text.tokenConnected);
  await user.click(button(text.removeToken));
  await screen.findByText(text.disconnected);
  expect(onDirtyChange).toHaveBeenCalled();
  expect(onDirtyChange.mock.calls.every(([dirty]) => dirty === false)).toBe(true);
  expect(props.onSave).not.toHaveBeenCalled();
});

it("editing a Claude agent preserves its existing API key and sends no new key", async () => {
  bridge = await installFakeBridge([savedAgent({ hasApiKey: true })]);
  const user = userEvent.setup();
  history.replaceState(null, "", "#/agents/ada/edit");
  render(createElement(App));
  await screen.findByText(text.disconnected);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.selectOptions(select(S.backend.picker), "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "new-fixture-api-key");
  await user.selectOptions(select(S.backend.picker), "claude");
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.click(button(S.edit.save));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][1]).toBeUndefined();
  expect(bridge.keychain.set).toHaveBeenCalledTimes(1);
  expect(bridge.keychain.delete).not.toHaveBeenCalled();
  expect(await bridge.keychain.get("ada")).toBe("saved-test-key");
  expect(await readJson(bridge.root, "ada", "backend.json")).toEqual({ id: "claude", model: "claude-sonnet-4", authMethod: "cli", apiKey: "keychain" });
});

it("shows an inline error when install instructions cannot be opened", async () => {
  status({ installed: false, signedIn: false, tokenSaved: false });
  bridge.external.openExternal.mockRejectedValueOnce(new Error("private details"));
  const user = userEvent.setup();
  render(createElement(ClaudeConnection));
  await screen.findByText(text.notInstalled);
  await user.click(button(text.install));
  expect(screen.getByRole("alert").textContent).toBe(text.installError);
  expect(button(text.install).disabled).toBe(false);
});

it("allows retry after a Cancel transport failure", async () => {
  const user = await openConnection();
  await user.click(button(text.login));
  bridge.claude.cancelLogin.mockRejectedValueOnce(new Error(fakeToken));
  await user.click(button(text.cancel));
  expect(screen.getByRole("alert").textContent).toBe(text.loginError);
  expect(button(text.cancel).disabled).toBe(false);
  await user.click(button(text.cancel));
  await screen.findByText(text.loginCancelled);
  expect(bridge.claude.status).toHaveBeenCalledTimes(2);
});

it("shows the same saved token when another agent's form opens", async () => {
  const user = await openConnection();
  await user.type(tokenInput(), fakeToken);
  await user.click(button(text.connect));
  await screen.findByText(text.tokenConnected);
  cleanup();
  render(createElement(AgentEdit, { agent: savedAgent({ id: "another-agent" }), onSave: vi.fn(), onExit: vi.fn(), onDirtyChange: vi.fn() }));
  await screen.findByText(text.tokenConnected);
  expect(bridge.claudeFake.keychain.set).toHaveBeenCalledExactlyOnceWith(tokenAccount, fakeToken);
});

it("ignores an older mount's status response after connecting in StrictMode", async () => {
  const pending = deferred<StorageResult<ClaudeStatus>>();
  bridge.claude.status.mockReturnValueOnce(pending.promise);
  const user = userEvent.setup();
  render(createElement(StrictMode, null, createElement(ClaudeConnection)));
  await screen.findByText(text.disconnected);
  await user.type(tokenInput(), fakeToken);
  await user.click(button(text.connect));
  await screen.findByText(text.tokenConnected);
  await act(async () => pending.resolve({ ok: true, value: { installed: true, signedIn: false, tokenSaved: false } }));
  expect(screen.getByRole("status").textContent).toBe(text.tokenConnected);
});
