// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { S } from "../src/strings.js";
import { App } from "../ui/src/App";
import { installFakeBridge } from "./fake-bridge.js";
import { THEME_KEY } from "../ui/src/lib/storage-keys";
import { loadTheme } from "../ui/src/lib/theme";
import { deferred } from "./agent-fixtures.js";
import type { StorageResult } from "../src/storage-result.js";
import type { SavedSettings } from "../src/settings/settings.js";

afterEach(() => {
  cleanup(); vi.restoreAllMocks(); localStorage.clear(); location.hash = "";
  document.documentElement.removeAttribute("data-theme");
});

it.each(["light", "dark", "auto"] as const)("loads saved %s before rendering", async (theme) => {
  const f = await installFakeBridge(); await f.settingsStore.setTheme(theme);
  await loadTheme();
  expect(document.documentElement.getAttribute("data-theme")).toBe(theme === "auto" ? null : theme);
  location.hash = "#/profile";
  render(createElement(App));
  expect(screen.getByRole("radio", { name: S.theme[theme] }).getAttribute("aria-checked")).toBe("true");
});

it.each(["light", "dark", "auto"] as const)("copies legacy %s to settings, then removes it exactly once", async (theme) => {
  const f = await installFakeBridge();
  localStorage.setItem(THEME_KEY, theme);
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  const pending = deferred<StorageResult<SavedSettings>>();
  f.settings.setTheme.mockReturnValueOnce(pending.promise);
  const loading = loadTheme();
  await waitFor(() => expect(f.settings.setTheme).toHaveBeenCalledWith(theme));
  expect(remove).not.toHaveBeenCalled();
  const saved = await f.settingsStore.setTheme(theme); pending.resolve({ ok: true, value: saved }); await loading;
  expect(localStorage.getItem(THEME_KEY)).toBeNull();
  expect(remove).toHaveBeenCalledWith(THEME_KEY);
  await loadTheme(); expect(f.settings.setTheme).toHaveBeenCalledOnce();
});

it("prefers saved settings over a legacy value and ignores invalid legacy values", async () => {
  const f = await installFakeBridge();
  localStorage.setItem(THEME_KEY, "bad"); await loadTheme();
  expect(f.settings.setTheme).not.toHaveBeenCalled();
  await f.settingsStore.setTheme("dark"); localStorage.setItem(THEME_KEY, "auto");
  await loadTheme();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  expect(f.settings.setTheme).not.toHaveBeenCalled(); expect(localStorage.getItem(THEME_KEY)).toBeNull();
});

it("retains the legacy key when migration cannot be saved and retries on the next load", async () => {
  const f = await installFakeBridge(); localStorage.setItem(THEME_KEY, "dark");
  f.settings.setTheme.mockResolvedValueOnce({ ok: false, code: "storage" });
  await loadTheme();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  expect(localStorage.getItem(THEME_KEY)).toBe("dark");
  await loadTheme(); expect(localStorage.getItem(THEME_KEY)).toBeNull();
  expect(f.settingsStore.current.theme).toBe("dark");
});

it("falls back to light on a settings error and tolerates inaccessible local storage", async () => {
  const f = await installFakeBridge(); await f.settingsStore.setTheme("dark");
  f.settings.get.mockRejectedValueOnce(new Error("unavailable")); await loadTheme();
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
  await loadTheme(); expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
});

it("keeps the General picker and profile switch in sync and persists every choice", async () => {
  const f = await installFakeBridge(); location.hash = "#/settings";
  render(createElement(App)); const user = userEvent.setup();
  const picker = await screen.findByRole("combobox", { name: S.settings.theme });
  await user.selectOptions(picker, "dark");
  await user.click(screen.getByRole("link", { name: S.profile.open }));
  expect(screen.getByRole("radio", { name: S.theme.dark }).getAttribute("aria-checked")).toBe("true");
  for (const theme of ["auto", "light", "dark"] as const) {
    await user.click(screen.getByRole("radio", { name: S.theme[theme] }));
    expect(document.documentElement.getAttribute("data-theme")).toBe(theme === "auto" ? null : theme);
    await waitFor(() => expect(f.settingsStore.current.theme).toBe(theme));
    await user.click(screen.getByRole("link", { name: S.nav.settings }));
    expect((await screen.findByRole("combobox", { name: S.settings.theme }) as HTMLSelectElement).value).toBe(theme);
    await user.click(screen.getByRole("link", { name: S.profile.open }));
    expect(screen.getByRole("radio", { name: S.theme[theme] }).getAttribute("aria-checked")).toBe("true");
  }
  const calls = f.settings.setTheme.mock.calls.length;
  await user.click(screen.getByRole("radio", { name: S.theme.dark }));
  expect(f.settings.setTheme).toHaveBeenCalledTimes(calls);
});

it("keeps an unsaved choice for this run and shows a General hint until a successful save", async () => {
  const f = await installFakeBridge(); f.settings.setTheme.mockResolvedValueOnce({ ok: false, code: "storage" });
  location.hash = "#/profile";
  const user = userEvent.setup(); render(createElement(App));
  await user.click(screen.getByRole("radio", { name: S.theme.dark }));
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("link", { name: S.nav.settings }));
  expect((await screen.findByText(S.settings.themeSaveError)).getAttribute("role")).toBe("alert");
  await user.selectOptions(screen.getByRole("combobox", { name: S.settings.theme }), "auto");
  await waitFor(() => expect(screen.queryByText(S.settings.themeSaveError)).toBeNull());
  expect(f.settingsStore.current.theme).toBe("auto");
});
