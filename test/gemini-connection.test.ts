// @vitest-environment jsdom
import { createElement, StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GEMINI_KEY_URL, type GeminiStatus } from "../src/gemini-bridge.js";
import type { StorageResult } from "../src/storage-result.js";
import { S } from "../src/strings.js";
import { GeminiConnection } from "../ui/src/builder/gemini-connection";
import { deferred } from "./agent-fixtures.js";
import { button, installFakeBridge } from "./fake-bridge.js";

const text = S.settings.geminiKey;
const fakeKey = "test-key-123";
let bridge: Awaited<ReturnType<typeof installFakeBridge>>;
beforeEach(async () => {
  bridge = await installFakeBridge();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
const input = () => screen.getByLabelText(text.label) as HTMLInputElement;
async function open(connected = false) {
  if (connected) await bridge.keychain.set("gemini:api-key", fakeKey);
  render(createElement(GeminiConnection));
  await screen.findByText(connected ? text.connected : text.disconnected);
  return userEvent.setup();
}
function dialog() {
  return within(screen.getByRole("dialog", { name: text.removeTitle }));
}

it("shows loading until status arrives", async () => {
  const pending = deferred<StorageResult<GeminiStatus>>();
  bridge.gemini.status.mockReturnValueOnce(pending.promise);
  render(createElement(GeminiConnection));
  expect(screen.getByRole("status").textContent).toBe(text.loading);
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  expect(screen.queryByLabelText(text.label)).toBeNull();
  await act(async () =>
    pending.resolve({ ok: true, value: { keychainAvailable: true, connected: false } }),
  );
  expect(screen.getByRole("status").textContent).toBe(text.disconnected);
});

it.each([false, true])(
  "shows a safe load error and retries (rejected promise: %s)",
  async (reject) => {
    if (reject) bridge.gemini.status.mockRejectedValueOnce(new Error(fakeKey));
    else bridge.gemini.status.mockResolvedValueOnce({ ok: false, code: "storage" });
    render(createElement(GeminiConnection));
    expect((await screen.findByRole("alert")).textContent).toBe(text.loadError);
    await userEvent.setup().click(button(S.common.retry));
    await screen.findByText(text.disconnected);
    expect(bridge.gemini.status).toHaveBeenCalledTimes(2);
  },
);

it("saves only through the bridge, clears the field and confirms removal", async () => {
  const user = await open();
  const write = vi.spyOn(Storage.prototype, "setItem");
  expect(input().type).toBe("password");
  expect(input().autocomplete).toBe("off");
  expect(input().getAttribute("spellcheck")).toBe("false");
  expect(screen.getByText(text.hint)).toBeTruthy();
  expect(button(text.save).disabled).toBe(true);
  await user.type(input(), "   ");
  expect(button(text.save).disabled).toBe(true);
  await user.clear(input());
  await user.type(input(), fakeKey);
  await user.click(button(text.save));
  await screen.findByText(text.connected);
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
  expect(document.activeElement).toBe(screen.getByRole("status"));
  expect(bridge.gemini.save).toHaveBeenCalledExactlyOnceWith(fakeKey);
  expect(bridge.keychain.set).toHaveBeenCalledExactlyOnceWith("gemini:api-key", fakeKey);
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(text.label)).toBeNull();
  await user.click(button(text.remove));
  expect(bridge.gemini.remove).not.toHaveBeenCalled();
  await user.click(dialog().getByRole("button", { name: text.cancel }));
  expect(bridge.gemini.remove).not.toHaveBeenCalled();
  expect(screen.getByText(text.connected)).toBeTruthy();
  await user.click(button(text.remove));
  await user.click(dialog().getByRole("button", { name: text.remove }));
  await screen.findByText(text.disconnected);
  expect(document.activeElement).toBe(screen.getByRole("status"));
  expect(input().value).toBe("");
  expect(bridge.gemini.remove).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.keychain.delete).toHaveBeenCalledExactlyOnceWith("gemini:api-key");
  expect(bridge.gemini.status).toHaveBeenCalledOnce();
});

it("shows a keychain read error with Retry, then loads the saved connection", async () => {
  await bridge.keychain.set("gemini:api-key", fakeKey);
  bridge.keychain.get.mockRejectedValueOnce(new Error(`tool output: ${fakeKey}`));
  render(createElement(GeminiConnection));
  expect((await screen.findByRole("alert")).textContent).toBe(text.loadError);
  expect(screen.queryByText(text.disconnected)).toBeNull();
  expect(screen.queryByLabelText(text.label)).toBeNull();
  await userEvent.setup().click(button(S.common.retry));
  await screen.findByText(text.connected);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bridge.gemini.status).toHaveBeenCalledTimes(2);
});

it("saves with Enter and ignores empty or busy form submissions", async () => {
  const user = await open();
  const form = input().closest("form")!;
  fireEvent.submit(form);
  await user.type(input(), "   {Enter}");
  expect(bridge.gemini.save).not.toHaveBeenCalled();
  await user.clear(input());
  const pending = deferred<StorageResult<void>>();
  bridge.gemini.save.mockReturnValueOnce(pending.promise);
  await user.type(input(), fakeKey + "{Enter}");
  expect(bridge.gemini.save).toHaveBeenCalledExactlyOnceWith(fakeKey);
  fireEvent.submit(form);
  expect(bridge.gemini.save).toHaveBeenCalledOnce();
  await act(async () => pending.resolve({ ok: true, value: undefined }));
  expect(document.activeElement).toBe(screen.getByRole("status"));
});

it.each(["invalid", "storage"] as const)(
  "keeps the %s save error and field enabled while opening the key page",
  async (code) => {
    const user = await open();
    bridge.gemini.save.mockResolvedValueOnce({ ok: false, code });
    await user.type(input(), fakeKey);
    await user.click(button(text.save));
    const message = code === "invalid" ? text.invalid : text.storageError;
    const pending = deferred<StorageResult<void>>();
    bridge.gemini.openKeyPage.mockReturnValueOnce(pending.promise);
    await user.click(screen.getByRole("link", { name: text.keyPage }));
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(input().disabled).toBe(false);
    expect(button(text.save).disabled).toBe(false);
    await act(async () => pending.resolve({ ok: false, code: "storage" }));
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText(text.keyPageError)).toBeTruthy();
  },
);

it.each(["invalid", "storage", "unexpected"])("shows a safe %s save error", async (kind) => {
  const user = await open();
  const log = vi.spyOn(console, "error");
  if (kind === "storage") bridge.keychain.set.mockRejectedValueOnce(new Error(fakeKey));
  if (kind === "unexpected") bridge.gemini.save.mockRejectedValueOnce(new Error(fakeKey));
  const value = kind === "invalid" ? "test key" : fakeKey;
  await user.type(input(), value);
  await user.click(button(text.save));
  expect(screen.getByRole("alert").textContent).toBe(
    kind === "invalid" ? text.invalid : text.storageError,
  );
  expect(input().getAttribute("aria-invalid")).toBe(String(kind === "invalid"));
  if (kind === "invalid")
    expect(input().getAttribute("aria-describedby")).toContain(screen.getByRole("alert").id);
  expect(input().value).toBe(value);
  expect(button(text.save).disabled).toBe(false);
  expect(log).not.toHaveBeenCalled();
});

it("disables input and Save when the keychain is unavailable", async () => {
  bridge.keychain.available.mockResolvedValue(false);
  const user = await open();
  expect(input().getAttribute("aria-describedby")).toContain(screen.getByText(text.unavailable).id);
  expect(input().disabled).toBe(true);
  expect(button(text.save).disabled).toBe(true);
  await user.click(button(text.save));
  expect(bridge.gemini.save).not.toHaveBeenCalled();
});

it("disables input and Save during saving", async () => {
  const user = await open();
  const pending = deferred<StorageResult<void>>();
  bridge.gemini.save.mockReturnValueOnce(pending.promise);
  await user.type(input(), fakeKey);
  await user.click(button(text.save));
  expect(input().disabled).toBe(true);
  expect(button(text.save).disabled).toBe(true);
  await user.click(button(text.save));
  await user.click(screen.getByRole("link", { name: text.keyPage }));
  expect(bridge.gemini.openKeyPage).not.toHaveBeenCalled();
  expect(bridge.gemini.save).toHaveBeenCalledOnce();
  await act(async () => pending.resolve({ ok: true, value: undefined }));
  expect(screen.getByText(text.connected)).toBeTruthy();
});

it("stays connected after removal fails and allows retry", async () => {
  const user = await open(true);
  bridge.keychain.delete.mockRejectedValueOnce(new Error(fakeKey));
  await user.click(button(text.remove));
  await user.click(dialog().getByRole("button", { name: text.remove }));
  expect(dialog().getByRole("alert").textContent).toBe(text.removeError);
  expect(screen.getByText(text.connected)).toBeTruthy();
  await user.click(dialog().getByRole("button", { name: text.cancel }));
  expect(screen.getByRole("alert").textContent).toBe(text.removeError);
  await user.click(button(text.remove));
  await user.click(dialog().getByRole("button", { name: text.remove }));
  await screen.findByText(text.disconnected);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("disables confirmation actions during removal", async () => {
  const user = await open(true);
  const pending = deferred<StorageResult<void>>();
  bridge.gemini.remove.mockReturnValueOnce(pending.promise);
  await user.click(button(text.remove));
  await user.click(dialog().getByRole("button", { name: text.remove }));
  for (const name of [text.cancel, text.remove])
    expect((dialog().getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeTruthy();
  await act(async () => pending.resolve({ ok: true, value: undefined }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens the fixed key page through the bridge and handles failure", async () => {
  const user = await open();
  const link = screen.getByRole("link", { name: text.keyPage });
  expect(link.getAttribute("href")).toBe(GEMINI_KEY_URL);
  await user.click(link);
  expect(bridge.gemini.openKeyPage).toHaveBeenCalledExactlyOnceWith();
  expect(bridge.external.openExternal).toHaveBeenCalledExactlyOnceWith(GEMINI_KEY_URL);
  bridge.external.openExternal.mockRejectedValueOnce(new Error(fakeKey));
  await user.click(link);
  expect(screen.getByRole("alert").textContent).toBe(text.keyPageError);
});

it("ignores stale status responses under StrictMode", async () => {
  const pending = deferred<StorageResult<GeminiStatus>>();
  bridge.gemini.status.mockReturnValueOnce(pending.promise);
  render(createElement(StrictMode, null, createElement(GeminiConnection)));
  await screen.findByText(text.disconnected);
  const user = userEvent.setup();
  await user.type(input(), fakeKey);
  await user.click(button(text.save));
  await screen.findByText(text.connected);
  await act(async () =>
    pending.resolve({ ok: true, value: { keychainAvailable: true, connected: false } }),
  );
  expect(screen.getByRole("status").textContent).toBe(text.connected);
});
