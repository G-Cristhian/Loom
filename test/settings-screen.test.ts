// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import type { StorageResult } from "../src/storage-result.js";

const text = S.settings;
afterEach(() => { cleanup(); vi.restoreAllMocks(); location.hash = ""; localStorage.clear(); });
async function open() {
  const f = await installFakeBridge(); location.hash = "#/settings";
  render(createElement(App));
  await screen.findByRole("region", { name: text.general });
  await screen.findAllByText(S.backend.cli.disconnected);
  return { ...f, user: userEvent.setup() };
}
const clearButton = () => screen.getByRole("button", { name: text.clear });
const pathForm = (backend: "claude" | "codex") => within(screen.getByRole("form", { name: text[backend === "claude" ? "claudePath" : "codexPath"] }));

it("renders all sections, app version, connections and Gemini coming soon", async () => {
  await open();
  for (const name of [text.general, text.storage, text.providers, text.advanced]) expect(screen.getByRole("heading", { name })).toBeTruthy();
  expect(screen.getByText(`${text.version}: 0.1.0`)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: text.claude })).getByRole("button", { name: S.backend.claude.login })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: text.chatgpt })).getByRole("button", { name: S.backend.codex.login })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: text.gemini })).getByText(text.comingSoon)).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Backend/ })).toBeNull();
});

it.each([["darwin", text.finder], ["win32", text.explorer], ["linux", text.openFolder]])("opens the data folder on %s and the releases page", async (platform, label) => {
  const f = await installFakeBridge();
  f.settings.info.mockResolvedValue({ ok: true, value: { version: "2.3.4", dataFolder: f.root, platform, detected: {} } });
  location.hash = "#/settings"; render(createElement(App)); const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: label }));
  expect(f.settings.openDataFolder).toHaveBeenCalledExactlyOnceWith();
  expect(f.external.openPath).toHaveBeenCalledWith(f.root);
  expect(screen.getByText(f.root).className).toContain("select-text");
  await user.click(screen.getByRole("button", { name: text.releases }));
  expect(f.settings.openReleases).toHaveBeenCalledExactlyOnceWith();
  expect(screen.getByText(`${text.version}: 2.3.4`)).toBeTruthy();
  expect(screen.getAllByText(text.notFound)).toHaveLength(2);
});

it("confirms permanent deletion, cancels safely, then clears and refreshes the sessions list", async () => {
  const f = await open();
  await f.sessionStore.create({ agentId: "ada", agentName: "Ada", agentBackend: "claude", text: "Conversation" });
  await f.user.click(clearButton());
  let dialog = within(screen.getByRole("dialog", { name: text.clearTitle }));
  expect(dialog.getByText(text.clearDescription)).toBeTruthy();
  await f.user.click(dialog.getByRole("button", { name: text.cancel }));
  expect(f.sessions.clear).not.toHaveBeenCalled();
  await f.user.click(clearButton());
  dialog = within(screen.getByRole("dialog", { name: text.clearTitle }));
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  await screen.findByText(text.cleared);
  expect(f.sessions.clear).toHaveBeenCalledOnce(); expect(f.sessions.list).toHaveBeenCalledOnce();
  expect(await f.sessionStore.list()).toEqual([]);
  await f.user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await screen.findByRole("heading", { name: S.sessions.empty });
  expect(screen.queryByText("Conversation")).toBeNull();
});

it("disables clearing while any reply runs, including if one starts with the dialog open", async () => {
  const f = await open();
  await act(async () => { f.emitSession({ sessionId: "one", type: "started" }); f.emitSession({ sessionId: "two", type: "started" }); });
  expect((clearButton() as HTMLButtonElement).disabled).toBe(true); expect(screen.getByText(text.running)).toBeTruthy();
  await act(async () => { f.emitSession({ sessionId: "one", type: "error", code: "failed" }); });
  expect((clearButton() as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { f.emitSession({ sessionId: "two", type: "error", code: "failed" }); });
  await f.user.click(clearButton());
  await act(async () => { f.emitSession({ sessionId: "three", type: "started" }); });
  const dialog = within(screen.getByRole("dialog"));
  expect((dialog.getByRole("button", { name: text.clear }) as HTMLButtonElement).disabled).toBe(true);
  await f.user.click(dialog.getByRole("button", { name: text.cancel }));
  expect(f.sessions.clear).not.toHaveBeenCalled();
});

it.each(["storage", "busy"] as const)("shows a clear error for %s and allows retry", async (code) => {
  const f = await open(); f.sessions.clear.mockResolvedValueOnce({ ok: false, code });
  await f.user.click(clearButton());
  const dialog = within(screen.getByRole("dialog"));
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  expect((await dialog.findByRole("alert")).textContent).toBe(code === "busy" ? text.running : text.clearError);
  expect(f.sessions.list).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  await screen.findByText(text.cleared);
});

it("prevents duplicate clears and closing while deletion is pending", async () => {
  const f = await open(); const pending = deferred<StorageResult<void>>(); f.sessions.clear.mockReturnValueOnce(pending.promise);
  await f.user.click(clearButton()); const dialog = within(screen.getByRole("dialog"));
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  expect((dialog.getByRole("button", { name: text.clear }) as HTMLButtonElement).disabled).toBe(true);
  expect((dialog.getByRole("button", { name: text.cancel }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { pending.resolve({ ok: true, value: undefined }); });
  await screen.findByText(text.cleared); expect(f.sessions.clear).toHaveBeenCalledOnce();
});

it.each(["claude", "codex"] as const)("saves and resets the %s path, refreshes info and its connection, and shows invalid paths", async (backend) => {
  const f = await open();
  const command = join(f.root, `${backend}-fixture`); await fs.writeFile(command, "fake", { mode: 0o700 });
  const form = pathForm(backend); const input = form.getByRole("textbox");
  expect((input as HTMLInputElement).placeholder).toBe(text.autoDetect);
  expect(form.getByText(`${text.detected} /fake/bin/${backend}`)).toBeTruthy();
  const previousChecks = f[backend].status.mock.calls.length;
  const other = backend === "claude" ? "codex" : "claude"; const otherChecks = f[other].status.mock.calls.length;
  await f.user.type(input, command); await f.user.click(form.getByRole("button", { name: text.save }));
  await form.findByText(text.pathSaved);
  await waitFor(() => expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 1));
  expect(f[other].status).toHaveBeenCalledTimes(otherChecks);
  expect(f.settings.setCliPath).toHaveBeenLastCalledWith(backend, command);
  expect(f.settings.info).toHaveBeenCalledTimes(2);
  expect(f[backend === "claude" ? "claudeFake" : "codexFake"].execute.mock.calls.at(-1)?.[0]).toBe(command);
  await f.user.click(form.getByRole("button", { name: text.reset }));
  await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
  expect(f.settings.setCliPath).toHaveBeenLastCalledWith(backend, "");
  await waitFor(() => expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 2));
  await f.user.type(input, "/missing-fixture-cli"); await f.user.click(form.getByRole("button", { name: text.save }));
  await form.findByText(text.invalidPath);
  expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 2);
});

it("loads saved path values and reports path storage and info refresh failures separately", async () => {
  const f = await installFakeBridge();
  const path = join(f.root, "fixture-cli"); await fs.writeFile(path, "fake", { mode: 0o700 });
  await f.settingsStore.update({ claudePath: path });
  location.hash = "#/settings"; render(createElement(App)); const user = userEvent.setup();
  const input = await screen.findByRole("textbox", { name: text.claudePath }); expect((input as HTMLInputElement).value).toBe(path);
  f.settings.setCliPath.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(pathForm("claude").getByRole("button", { name: text.save })); await screen.findByText(text.pathError);
  f.settings.info.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(pathForm("claude").getByRole("button", { name: text.reset }));
  await screen.findByText(text.infoError); expect((input as HTMLInputElement).value).toBe("");
});

it("reports loading and opening failures with safe UI strings", async () => {
  const f = await installFakeBridge(); f.settings.info.mockResolvedValueOnce({ ok: false, code: "storage" });
  location.hash = "#/settings"; render(createElement(App)); const user = userEvent.setup();
  await screen.findByText(text.loadError); await user.click(screen.getByRole("button", { name: text.retry }));
  f.settings.openDataFolder.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(await screen.findByRole("button", { name: text.openFolder })); await screen.findByText(text.folderError);
  f.settings.openReleases.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(screen.getByRole("button", { name: text.releases })); await screen.findByText(text.releasesError);
});

it("keeps running state when navigating from a session to Settings", async () => {
  const agent = savedAgent(); const f = await installFakeBridge([agent]);
  f.claudeFake.execute.mockImplementation((_command, _args, _options, callback) => { callback(null, '{"loggedIn":true}', ""); return { stdin: null }; });
  location.hash = "#/sessions/new"; render(createElement(App)); const user = userEvent.setup();
  const picker = await screen.findByRole("combobox", { name: S.sessions.agent });
  await user.selectOptions(picker, "ada"); await user.type(screen.getByRole("textbox", { name: S.sessions.message }), "Hello");
  await user.click(screen.getByRole("button", { name: S.sessions.send }));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("link", { name: S.nav.settings }));
  expect((await screen.findByRole("button", { name: text.clear }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { f.sessionSpawn.line({ type: "result", subtype: "success", is_error: false, result: "Done" }); });
  await waitFor(() => expect((clearButton() as HTMLButtonElement).disabled).toBe(false));
});
