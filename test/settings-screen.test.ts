// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import type { StorageResult } from "../src/storage-result.js";

const text = S.settings;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  location.hash = "";
  localStorage.clear();
});
async function open() {
  const f = await installFakeBridge();
  location.hash = "#/settings";
  render(createElement(App));
  await screen.findByRole("region", { name: text.storage });
  await screen.findAllByText(S.backend.cli.disconnected);
  return { ...f, user: userEvent.setup() };
}
const clearButton = () => screen.getByRole("button", { name: text.clear });
const pathForm = (backend: "claude" | "codex" | "gemini") =>
  within(screen.getByRole("region", { name: text[`${backend}Path`] }));

it("renders all sections and the Gemini API key panel", async () => {
  await open();
  for (const name of [text.storage, text.providers, text.advanced])
    expect(screen.getByRole("heading", { name })).toBeTruthy();
  expect(screen.queryByText(S.theme.label)).toBeNull();
  expect(screen.queryByText(S.profile.version)).toBeNull();
  expect(screen.queryByText("0.1.0")).toBeNull();
  expect(screen.queryByRole("button", { name: S.profile.releasesLink })).toBeNull();
  expect(
    within(screen.getByRole("region", { name: text.claude })).getByRole("button", {
      name: S.backend.claude.login,
    }),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: text.chatgpt })).getByRole("button", {
      name: S.backend.codex.login,
    }),
  ).toBeTruthy();
  const gemini = screen.getByRole("region", { name: text.gemini });
  expect(gemini.className).toBe("form");
  expect(within(gemini).getByLabelText(text.geminiKey.label)).toBeTruthy();
  expect(within(gemini).getByText(text.geminiKey.disconnected)).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Backend/ })).toBeNull();
});

it.each([
  ["darwin", text.finder],
  ["win32", text.explorer],
  ["linux", text.openFolder],
])("opens the data folder on %s", async (platform, label) => {
  const f = await installFakeBridge();
  f.settings.info.mockResolvedValue({
    ok: true,
    value: {
      version: "2.3.4",
      dataFolder: f.root,
      platform,
      cli: { claude: {}, codex: {}, gemini: {} },
    },
  });
  location.hash = "#/settings";
  render(createElement(App));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: label }));
  expect(f.settings.openDataFolder).toHaveBeenCalledExactlyOnceWith();
  expect(f.external.openPath).toHaveBeenCalledWith(f.root);
  expect(screen.getByText(f.root).className).toContain("select-text");
  expect(screen.getAllByText(text.notFound)).toHaveLength(3);
});

it("confirms permanent deletion, cancels safely, then clears and refreshes the sessions list", async () => {
  const f = await open();
  await f.sessionStore.create({
    agentId: "ada",
    agentName: "Ada",
    agentBackend: "claude",
    text: "Conversation",
  });
  const schedule = await f.scheduleStore.create(scheduleInput());
  const runPath = join(f.root, "schedules", schedule.id, "runs", "run.json");
  await fs.writeFile(runPath, JSON.stringify(scheduleRun()));
  f.sessions.list.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(clearButton());
  let dialog = within(screen.getByRole("dialog", { name: text.clearTitle }));
  expect(dialog.getByText(text.clearDescription)).toBeTruthy();
  await f.user.click(dialog.getByRole("button", { name: text.cancel }));
  expect(f.sessions.clear).not.toHaveBeenCalled();
  await f.user.click(clearButton());
  dialog = within(screen.getByRole("dialog", { name: text.clearTitle }));
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  await screen.findByText(text.cleared);
  expect(f.sessions.clear).toHaveBeenCalledOnce();
  expect(f.sessions.list).not.toHaveBeenCalled();
  expect(await f.sessionStore.list()).toEqual([]);
  expect(await f.scheduleStore.list()).toEqual([schedule]);
  expect(await f.scheduleStore.listRuns(schedule.id)).toEqual([scheduleRun()]);
  f.sessions.list.mockReset().mockImplementation(() => Promise.resolve({ ok: true, value: [] }));
  await f.user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await screen.findByRole("heading", { name: S.sessions.empty });
  expect(screen.queryByText("Conversation")).toBeNull();
});

it("disables clearing while any reply runs, including if one starts with the dialog open", async () => {
  const f = await open();
  await act(async () => {
    f.emitSession({ sessionId: "one", type: "started" });
    f.emitSession({ sessionId: "two", type: "started" });
  });
  expect((clearButton() as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(text.running)).toBeTruthy();
  await act(async () => {
    f.emitSession({ sessionId: "one", type: "error", code: "failed" });
  });
  expect((clearButton() as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    f.emitSession({ sessionId: "two", type: "error", code: "failed" });
  });
  await f.user.click(clearButton());
  await act(async () => {
    f.emitSession({ sessionId: "three", type: "started" });
  });
  const dialog = within(screen.getByRole("dialog"));
  expect((dialog.getByRole("button", { name: text.clear }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await f.user.click(dialog.getByRole("button", { name: text.cancel }));
  expect(f.sessions.clear).not.toHaveBeenCalled();
});

it.each(["storage", "busy"] as const)(
  "shows a clear error for %s and allows retry",
  async (code) => {
    const f = await open();
    f.sessions.clear.mockResolvedValueOnce({ ok: false, code });
    await f.user.click(clearButton());
    const dialog = within(screen.getByRole("dialog"));
    await f.user.click(dialog.getByRole("button", { name: text.clear }));
    expect((await dialog.findByRole("alert")).textContent).toBe(
      code === "busy" ? text.running : text.clearError,
    );
    expect(f.sessions.list).not.toHaveBeenCalled();
    await f.user.click(dialog.getByRole("button", { name: text.clear }));
    await screen.findByText(text.cleared);
  },
);

it("prevents duplicate clears and closing while deletion is pending", async () => {
  const f = await open();
  const pending = deferred<StorageResult<void>>();
  f.sessions.clear.mockReturnValueOnce(pending.promise);
  await f.user.click(clearButton());
  const dialog = within(screen.getByRole("dialog"));
  await f.user.click(dialog.getByRole("button", { name: text.clear }));
  expect((dialog.getByRole("button", { name: text.clear }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((dialog.getByRole("button", { name: text.cancel }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  await act(async () => {
    pending.resolve({ ok: true, value: undefined });
  });
  await screen.findByText(text.cleared);
  expect(f.sessions.clear).toHaveBeenCalledOnce();
});

it.each(["claude", "codex"] as const)(
  "chooses and resets the %s path, refreshes status and reports invalid picks",
  async (backend) => {
    const f = await open();
    const command = join(f.root, `${backend}-fixture`);
    await fs.writeFile(command, "fake", { mode: 0o700 });
    const form = pathForm(backend);
    expect(form.queryByRole("textbox")).toBeNull();
    expect(form.getByText(text.autoDetect)).toBeTruthy();
    expect(form.getByText(text.detected(`/fake/bin/${backend}`))).toBeTruthy();
    expect((form.getByRole("button", { name: text.reset }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    const previousChecks = f[backend].status.mock.calls.length;
    const other = backend === "claude" ? "codex" : "claude";
    const otherChecks = f[other].status.mock.calls.length;
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [command] });
    await f.user.click(form.getByRole("button", { name: text.choose }));
    await form.findByText(text.usingOverride);
    expect(form.getByText(command)).toBeTruthy();
    expect(form.queryByText(text.detected(`/fake/bin/${backend}`))).toBeNull();
    await waitFor(() => expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 1));
    expect(f[other].status).toHaveBeenCalledTimes(otherChecks);
    expect(f.settings.chooseCliPath).toHaveBeenLastCalledWith(backend);
    expect(f.settings.info).toHaveBeenCalledTimes(2);
    expect(f[`${backend}Fake`].execute.mock.calls.at(-1)?.[0]).toBe(command);
    await f.user.click(form.getByRole("button", { name: text.reset }));
    await form.findByText(text.autoDetect);
    expect(f.settings.resetCliPath).toHaveBeenLastCalledWith(backend);
    await waitFor(() => expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 2));
    f.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ["/missing-fixture-cli"],
    });
    await f.user.click(form.getByRole("button", { name: text.choose }));
    await form.findByText(text.invalidPath);
    expect(f[backend].status).toHaveBeenCalledTimes(previousChecks + 2);
  },
);

it("shows broken overrides and reports save and info refresh failures separately", async () => {
  const f = await installFakeBridge();
  const path = join(f.root, "fixture-cli");
  await fs.writeFile(path, "fake", { mode: 0o700 });
  await f.settingsStore.setCliPath("claude", path);
  await fs.rm(path);
  location.hash = "#/settings";
  render(createElement(App));
  const user = userEvent.setup();
  expect((await screen.findByText(text.brokenOverride)).getAttribute("role")).toBe("alert");
  expect(pathForm("claude").getByText(path)).toBeTruthy();
  f.settings.chooseCliPath.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(pathForm("claude").getByRole("button", { name: text.choose }));
  await screen.findByText(text.pathError);
  f.settings.info.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(pathForm("claude").getByRole("button", { name: text.reset }));
  await screen.findByText(text.infoError);
  expect(pathForm("claude").getByText(text.autoDetect)).toBeTruthy();
});

it.each(["claude", "codex"] as const)(
  "disables %s Choose and Reset while its connection is busy",
  async (backend) => {
    const f = await installFakeBridge();
    const path = join(f.root, "fixture-cli");
    await fs.writeFile(path, "fake", { mode: 0o700 });
    await f.settingsStore.setCliPath(backend, path);
    const status = deferred<Awaited<ReturnType<typeof f.claude.status>>>();
    f[backend].status.mockReturnValueOnce(status.promise);
    location.hash = "#/settings";
    render(createElement(App));
    const user = userEvent.setup();
    await screen.findByRole("region", { name: text.advanced });
    const form = pathForm(backend);
    const disabled = () =>
      [text.choose, text.reset].map(
        (name) => (form.getByRole("button", { name }) as HTMLButtonElement).disabled,
      );
    expect(disabled()).toEqual([true, true]);
    await act(async () =>
      status.resolve({ ok: true, value: { installed: true, signedIn: false, tokenSaved: false } }),
    );
    await waitFor(() => expect(disabled()).toEqual([false, false]));
    await user.click(screen.getByRole("button", { name: S.backend[backend].login }));
    expect(disabled()).toEqual([true, true]);
    const other = backend === "claude" ? "codex" : "claude";
    expect(
      (pathForm(other).getByRole("button", { name: text.choose }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await user.click(form.getByRole("button", { name: text.choose }));
    await user.click(form.getByRole("button", { name: text.reset }));
    expect(f.settings.chooseCliPath).not.toHaveBeenCalled();
    expect(f.settings.resetCliPath).not.toHaveBeenCalled();
    await act(async () => {
      f[`${backend}Fake`].child.emit("close", 0);
    });
    await waitFor(() => expect(disabled()).toEqual([false, false]));
  },
);

it.each(["claude", "codex"] as const)(
  "preserves a %s login when a pending picker saves and rechecks status afterward",
  async (backend) => {
    const f = await open();
    const path = join(f.root, "fixture-cli");
    await fs.writeFile(path, "fake", { mode: 0o700 });
    const picker = deferred<{ canceled: boolean; filePaths: string[] }>();
    f.dialog.showOpenDialog.mockReturnValueOnce(picker.promise);
    const form = pathForm(backend);
    await f.user.dblClick(form.getByRole("button", { name: text.choose }));
    expect(f.settings.chooseCliPath).toHaveBeenCalledOnce();
    await f.user.click(screen.getByRole("button", { name: S.backend[backend].login }));
    await act(async () => picker.resolve({ canceled: false, filePaths: [path] }));
    await form.findByText(text.usingOverride);
    expect(f[backend].cancelLogin).not.toHaveBeenCalled();
    expect(f[`${backend}Fake`].child.kill).not.toHaveBeenCalled();
    expect(screen.getByText(S.backend.cli.signingIn)).toBeTruthy();
    await act(async () => {
      f[`${backend}Fake`].child.emit("close", 0);
    });
    await waitFor(() =>
      expect((form.getByRole("button", { name: text.choose }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    expect(f[backend].status.mock.calls.length).toBeGreaterThan(1);
    expect(f[`${backend}Fake`].execute.mock.calls.at(-1)?.[0]).toBe(path);
  },
);

it.each(["EACCES", "directory", "symlink"])(
  "shows the settings read hint for %s and disables path changes",
  async (kind) => {
    const f = await installFakeBridge();
    const path = join(f.root, "settings.json");
    if (kind === "directory") await fs.mkdir(path);
    else if (kind === "symlink") {
      await fs.writeFile(join(f.root, "target"), "{}");
      await fs.symlink(join(f.root, "target"), path);
    } else {
      await fs.writeFile(path, "{}");
      vi.spyOn(fs, "readFile").mockRejectedValueOnce(
        Object.assign(new Error("private failure"), { code: "EACCES" }),
      );
    }
    await f.settingsStore.initialize();
    location.hash = "#/settings";
    render(createElement(App));
    expect((await screen.findByText(text.readError)).getAttribute("role")).toBe("alert");
    for (const backend of ["claude", "codex"] as const) {
      const form = pathForm(backend);
      expect((form.getByRole("button", { name: text.choose }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(form.queryByText(text.notFound)).toBeNull();
    }
  },
);

it("reports loading and opening failures with safe UI strings", async () => {
  const f = await installFakeBridge();
  f.settings.info.mockResolvedValueOnce({ ok: false, code: "storage" });
  location.hash = "#/settings";
  render(createElement(App));
  const user = userEvent.setup();
  await screen.findByText(text.loadError);
  await user.click(screen.getByRole("button", { name: text.retry }));
  f.settings.openDataFolder.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.click(await screen.findByRole("button", { name: text.openFolder }));
  await screen.findByText(text.folderError);
});

it("keeps running state when navigating from a session to Settings", async () => {
  const agent = savedAgent();
  const f = await installFakeBridge([agent]);
  f.claudeFake.execute.mockImplementation((_command, _args, _options, callback) => {
    callback(null, '{"loggedIn":true}', "");
    return { stdin: null };
  });
  location.hash = "#/sessions/new";
  render(createElement(App));
  const user = userEvent.setup();
  const picker = await screen.findByRole("combobox", { name: S.sessions.agent });
  await user.selectOptions(picker, "ada");
  await user.type(screen.getByRole("textbox", { name: S.sessions.message }), "Hello");
  await user.click(screen.getByRole("button", { name: S.sessions.send }));
  await waitFor(() => expect(f.sessionSpawn.start).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("link", { name: S.nav.settings }));
  expect(
    ((await screen.findByRole("button", { name: text.clear })) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => {
    f.sessionSpawn.line({ type: "result", subtype: "success", is_error: false, result: "Done" });
  });
  await waitFor(() => expect((clearButton() as HTMLButtonElement).disabled).toBe(false));
});

it("chooses, validates and resets the Gemini CLI path alongside the other paths in Advanced", async () => {
  const f = await open();
  const section = within(screen.getByRole("region", { name: text.advanced }));
  for (const name of [text.claudePath, text.codexPath, text.geminiPath])
    expect(section.getByRole("region", { name })).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: text.gemini })).queryByRole("region", {
      name: text.geminiPath,
    }),
  ).toBeNull();
  const form = pathForm("gemini");
  expect(form.getByText(text.detected("/fake/bin/gemini"))).toBeTruthy();
  const command = join(f.root, "fixture.exe");
  await fs.writeFile(command, "fake", { mode: 0o700 });
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [command] });
  await f.user.click(form.getByRole("button", { name: text.choose }));
  await form.findByText(text.usingOverride);
  expect(f.settings.chooseCliPath).toHaveBeenLastCalledWith("gemini");
  expect(f.settingsStore.current.geminiPath).toBe(command);
  await f.user.click(form.getByRole("button", { name: text.reset }));
  await form.findByText(text.autoDetect);
  expect(f.settings.resetCliPath).toHaveBeenLastCalledWith("gemini");
  f.dialog.showOpenDialog.mockResolvedValueOnce({
    canceled: false,
    filePaths: ["/missing-fixture-cli"],
  });
  await f.user.click(form.getByRole("button", { name: text.choose }));
  await form.findByText(text.invalidPath);
  expect(f.geminiFake.execute).not.toHaveBeenCalled();
});

it("hides desktop settings and the data folder control in a browser", async () => {
  await installFakeBridge();
  window.loom.isWebBrowser = true;
  location.hash = "#/settings";
  render(createElement(App));
  await screen.findByRole("region", { name: text.storage });
  expect(screen.queryByRole("region", { name: S.browserAccess.title })).toBeNull();
  expect(screen.queryByRole("region", { name: text.providers })).toBeNull();
  expect(screen.queryByRole("button", { name: text.openFolder })).toBeNull();
});
