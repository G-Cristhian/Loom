// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import type { CodexStatus } from "../src/codex-bridge.js";
import type { StorageResult } from "../src/storage-result.js";
import { App } from "../ui/src/App";
import { CodexConnection } from "../ui/src/builder/codex-connection";
import { deferred, readJson, savedAgent } from "./agent-fixtures.js";
import { privateOutput } from "./cli-fixtures.js";
import { button, installFakeBridge, select, pickBackend } from "./fake-bridge.js";

const text = S.backend.codex;
const disconnected = { installed: true, signedIn: false };
const connected = { installed: true, signedIn: true, method: "chatgpt" } as const;
const backend = { id: "codex", model: "gpt-6-astra", authMethod: "cli" } as const;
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
function status(value: CodexStatus) {
  bridge.codex.status.mockResolvedValue({ ok: true, value });
}
async function openConnection(value?: CodexStatus) {
  if (value) status(value);
  const user = userEvent.setup();
  render(createElement(CodexConnection));
  await waitFor(() => expect(button(S.backend.cli.recheck).disabled).toBe(false));
  return user;
}
const confirmButton = (name: string) =>
  within(screen.getByRole("dialog", { name: text.disconnectTitle })).getByRole("button", { name });

it.each([
  [{ installed: false, signedIn: false }, text.notInstalled],
  [connected, text.chatgptConnected],
  [{ installed: true, signedIn: true, method: "apiKey" }, text.apiKeyConnected],
  [disconnected, S.backend.cli.disconnected],
] as const)("renders status %j", async (value, message) => {
  await openConnection(value);
  expect(screen.getByRole("status").textContent).toBe(message);
  expect(bridge.codex.status).toHaveBeenCalledOnce();
  expect(button(S.backend.cli.recheck).disabled).toBe(false);
  expect(!!screen.queryByRole("button", { name: S.backend.cli.install })).toBe(!value.installed);
  expect(!!screen.queryByRole("button", { name: text.login })).toBe(
    value.installed && !value.signedIn,
  );
  expect(!!screen.queryByRole("button", { name: text.disconnect })).toBe(value.signedIn);
});

it("confirms that Disconnect signs out this computer and terminal before logout", async () => {
  const user = await openConnection(connected);
  await user.click(button(text.disconnect));
  expect(screen.getByText(text.disconnectDescription)).toBeTruthy();
  expect(confirmButton(text.disconnect).dataset.variant).toBe("destructive");
  expect(bridge.codex.logout).not.toHaveBeenCalled();
  bridge.codexFake.execute.mockImplementation((_command, _args, _options, callback) => {
    callback(null, "", privateOutput);
    return { stdin: null };
  });
  status(disconnected);
  await user.click(confirmButton(text.disconnect));
  await screen.findByText(S.backend.cli.disconnected);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(bridge.codex.logout).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.codexFake.execute).toHaveBeenCalledWith(
    "/fake/bin/codex",
    ["logout"],
    expect.any(Object),
    expect.any(Function),
  );
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
});

it.each(["cancel", "close", "escape"])(
  "dismisses the Disconnect dialog with %s without signing out",
  async (action) => {
    const user = await openConnection(connected);
    await user.click(button(text.disconnect));
    if (action === "escape") await user.keyboard("{Escape}");
    else
      await user.click(confirmButton(action === "cancel" ? S.backend.cli.cancel : S.common.close));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.codex.logout).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe(text.chatgptConnected);
  },
);

it("disables actions during logout and shows a safe failure once after rechecking", async () => {
  const user = await openConnection(connected);
  const pending = deferred<StorageResult<void>>();
  bridge.codex.logout.mockReturnValueOnce(pending.promise);
  await user.click(button(text.disconnect));
  await user.click(confirmButton(text.disconnect));
  expect(button(text.disconnect).disabled).toBe(true);
  expect(button(S.backend.cli.recheck).disabled).toBe(true);
  await act(async () => pending.reject(new Error(privateOutput)));
  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
    text.logoutError,
  ]);
  expect(bridge.codex.status).toHaveBeenCalledTimes(2);
  expect(button(text.disconnect).disabled).toBe(false);
  await user.click(button(S.backend.cli.recheck));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("preserves a Codex agent's saved key and clears a GPT key typed before switching back", async () => {
  bridge = await installFakeBridge([savedAgent({ backend, hasApiKey: true })]);
  const user = userEvent.setup();
  history.replaceState(null, "", "#/agents/ada/edit");
  render(createElement(App));
  await screen.findByText(S.backend.cli.disconnected);
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await pickBackend(user, "gpt");
  await user.type(screen.getByLabelText(S.backend.apiKey), "new-fixture-api-key");
  await pickBackend(user, "codex");
  expect(screen.queryByLabelText(S.backend.apiKey)).toBeNull();
  await user.click(button(S.edit.save));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  await act(async () => {
    await bridge.save.mock.results[0].value;
  });
  expect(bridge.save.mock.calls[0][1]).toBeUndefined();
  expect(bridge.keychain.set).toHaveBeenCalledTimes(1);
  expect(bridge.keychain.delete).not.toHaveBeenCalled();
  expect(await bridge.keychain.get("ada")).toBe("saved-test-key");
  expect(await readJson(bridge.root, "ada", "backend.json")).toEqual({
    ...backend,
    model: "auto",
    apiKey: "keychain",
  });
}, 30_000);

it("shows only account models and marks an unavailable saved model while keeping the builder usable", async () => {
  bridge = await installFakeBridge([
    savedAgent({ backend: { id: "codex", model: "not-on-account", authMethod: "cli" } }),
  ]);
  const pending = deferred<StorageResult<import("../src/codex-models-fallback.js").CodexModels>>();
  bridge.codex.models.mockReturnValue(pending.promise);
  history.replaceState(null, "", "#/agents/ada/edit");
  render(createElement(App));
  await screen.findByText(S.backend.codex.modelLoading);
  expect(select(S.backend.model).value).toBe("not-on-account");
  expect(button(S.edit.save).disabled).toBe(false);
  await act(async () =>
    pending.resolve({
      ok: true,
      value: { models: [{ id: "allowed", label: "Allowed" }], defaultModel: "allowed" },
    }),
  );
  const group = within(select(S.backend.model)).getByRole("group", { name: S.backend.names.codex });
  expect(
    within(group)
      .getAllByRole<HTMLOptionElement>("option")
      .map((option) => [option.value, option.textContent]),
  ).toEqual([
    ["auto", S.backend.codex.automatic],
    ["allowed", "Allowed"],
    ["not-on-account", S.backend.codex.modelUnavailable("not-on-account")],
  ]);
});
