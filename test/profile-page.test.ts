// @vitest-environment jsdom
import { createElement } from "react";
import fs from "node:fs/promises";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { screenCopy } from "../ui/src/screen-copy";
import { S } from "../src/strings.js";
import { RELEASES_URL } from "../src/settings-ipc.js";
import type { SavedProfile, StorageUsage, ExportResult } from "../src/profile/profile.js";
import type { StorageResult } from "../src/storage-result.js";
import { App } from "../ui/src/App";
import { button, installFakeBridge, select, textbox } from "./fake-bridge.js";
import { deferred, savedAgent, unsupportedAgent } from "./agent-fixtures.js";

const text = S.profile;
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  location.hash = "";
  localStorage.clear();
});
const region = (name: string) => within(screen.getByRole("region", { name }));
const summary = (name: string) => screen.getByRole("heading", { name }).closest("summary")!;
const topbar = () => screen.getByRole("link", { name: text.open });
async function show() {
  location.hash = "#/profile";
  const view = render(createElement(App));
  await waitFor(() => expect(textbox(text.displayName).disabled).toBe(false));
  await waitFor(() => expect(select(text.defaultAgent).disabled).toBe(false));
  return { ...view, user: userEvent.setup() };
}
async function open() {
  const f = await installFakeBridge();
  return { ...f, ...(await show()) };
}

it("renders sections in order and keeps all disclosures collapsed without fetching storage or version", async () => {
  const f = await open();
  expect(
    [...screen.getByRole("main").querySelectorAll("h1, h2")].map((item) => item.textContent),
  ).toEqual([
    text.open,
    screenCopy.preferences,
    text.identity,
    text.defaults,
    S.theme.label,
    screenCopy.data,
    text.storage,
    text.export,
    screenCopy.help,
    text.shortcuts,
    text.version,
  ]);
  const details = [...screen.getByRole("main").querySelectorAll("details")];
  expect(details).toHaveLength(3);
  expect(details.every((item) => !item.open)).toBe(true);
  expect(screen.queryByRole("link", { name: /Back/ })).toBeNull();
  expect(f.profile.storage).not.toHaveBeenCalled();
  expect(f.settings.info).not.toHaveBeenCalled();
  expect(region(text.defaults).getByText(text.defaultsHint)).toBeTruthy();
  expect(select(text.defaultAgent).value).toBe("");
  expect(select(text.defaultProject).value).toBe("");
  expect(screen.getAllByRole("option", { name: text.noDefault })).toHaveLength(2);
});

it("previews initials live, saves a trimmed name to the top bar, and restores the icon for an empty name", async () => {
  const f = await open();
  const identity = screen.getByRole("region", { name: text.identity });
  expect(textbox(text.displayName).maxLength).toBe(100);
  expect(identity.querySelector(".avatar svg")).toBeTruthy();
  expect(topbar().querySelector("svg")).toBeTruthy();
  await f.user.type(textbox(text.displayName), "  Ada Lovelace  ");
  expect(identity.querySelector(".avatar")?.textContent).toBe("AL");
  expect(topbar().querySelector("svg")).toBeTruthy();
  await f.user.click(region(text.identity).getByRole("button", { name: text.save }));
  await waitFor(() => expect(topbar().textContent).toBe("AL"));
  expect(textbox(text.displayName).value).toBe("Ada Lovelace");
  expect(f.profileStore.current).toEqual({ displayName: "Ada Lovelace" });
  await f.user.click(screen.getByRole("link", { name: S.nav.agents }));
  expect(topbar().textContent).toBe("AL");
  await f.user.click(topbar());
  expect(textbox(text.displayName).value).toBe("Ada Lovelace");
  await f.user.clear(textbox(text.displayName));
  expect(
    screen.getByRole("region", { name: text.identity }).querySelector(".avatar svg"),
  ).toBeTruthy();
  await f.user.click(region(text.identity).getByRole("button", { name: text.save }));
  await waitFor(() => expect(topbar().querySelector("svg")).toBeTruthy());
  expect(f.profileStore.current).toEqual({});
});

it("preserves the saved avatar on a failed save, prevents duplicate saves and permits retry", async () => {
  const f = await installFakeBridge();
  await f.profileStore.save({ displayName: "Old Name" });
  const { user } = await show();
  const pending = deferred<StorageResult<SavedProfile>>();
  f.profile.save.mockReturnValueOnce(pending.promise);
  await user.clear(textbox(text.displayName));
  await user.type(textbox(text.displayName), "New Name");
  await user.dblClick(region(text.identity).getByRole("button", { name: text.save }));
  expect(f.profile.save).toHaveBeenCalledOnce();
  expect(topbar().textContent).toBe("ON");
  expect(
    (region(text.identity).getByRole("button", { name: text.save }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect((await region(text.identity).findByRole("alert")).textContent).toBe(text.saveError);
  expect(topbar().textContent).toBe("ON");
  expect(textbox(text.displayName).value).toBe("New Name");
  await user.click(region(text.identity).getByRole("button", { name: text.save }));
  await waitFor(() => expect(topbar().textContent).toBe("NN"));
});

it.each(["broken-file", "ipc-failure"])(
  "shows a non-blocking hint after %s and can save new details",
  async (kind) => {
    const f = await installFakeBridge();
    if (kind === "broken-file") {
      await fs.writeFile(join(f.root, "profile.json"), "broken");
      await f.profileStore.initialize();
    } else f.profile.get.mockResolvedValueOnce({ ok: false, code: "storage" });
    const { user } = await show();
    expect(screen.getByText(text.loadError).getAttribute("role")).toBe("alert");
    await user.type(textbox(text.displayName), "Ada");
    await user.click(region(text.identity).getByRole("button", { name: text.save }));
    await waitFor(() => expect(topbar().textContent).toBe("A"));
    expect(screen.queryByText(text.loadError)).toBeNull();
  },
);

it("loads names that arrive after mount and disables identity edits until then", async () => {
  const f = await installFakeBridge();
  const pending = deferred<StorageResult<SavedProfile>>();
  f.profile.get.mockReturnValueOnce(pending.promise);
  location.hash = "#/profile";
  render(createElement(App));
  expect(textbox(text.displayName).disabled).toBe(true);
  await act(async () => pending.resolve({ ok: true, value: { displayName: "Ada Lovelace" } }));
  expect(textbox(text.displayName).value).toBe("Ada Lovelace");
  expect(topbar().textContent).toBe("AL");
});

it("lists only session-capable agents, saves both defaults together, and pre-fills a new session", async () => {
  const unsupported = unsupportedAgent();
  const f = await installFakeBridge([savedAgent(), unsupported], [{ name: "App", type: "code" }]);
  await f.profileStore.save({ displayName: "Ada Lovelace" });
  const { user } = await show();
  await screen.findByRole("option", { name: "Ada" });
  expect(region(text.defaults).queryByRole("option", { name: "API" })).toBeNull();
  await user.selectOptions(select(text.defaultAgent), "ada");
  await user.selectOptions(select(text.defaultProject), "app");
  expect(f.profile.save).not.toHaveBeenCalled();
  await user.click(region(text.defaults).getByRole("button", { name: text.save }));
  await waitFor(() =>
    expect(f.profileStore.current).toEqual({
      displayName: "Ada Lovelace",
      defaultAgentId: "ada",
      defaultProjectId: "app",
    }),
  );
  await user.click(screen.getByRole("link", { name: S.nav.sessions }));
  await user.click(screen.getAllByRole("link", { name: S.sessions.newSession })[0]);
  await waitFor(() => expect(select(S.sessions.agent).value).toBe("ada"));
  expect(select(S.sessions.project).value).toBe("app");
  await user.selectOptions(select(S.sessions.project), "");
  expect(select(S.sessions.project).value).toBe("");
  await user.click(topbar());
  await user.selectOptions(select(text.defaultAgent), "");
  await user.selectOptions(select(text.defaultProject), "");
  await user.click(region(text.defaults).getByRole("button", { name: text.save }));
  await waitFor(() => expect(f.profileStore.current).toEqual({ displayName: "Ada Lovelace" }));
});

it("displays deleted defaults as No default and reports defaults save failures", async () => {
  const f = await installFakeBridge([savedAgent()], [{ name: "App", type: "code" }]);
  await f.profileStore.save({
    defaultAgentId: "deleted-agent",
    defaultProjectId: "deleted-project",
  });
  const { user } = await show();
  await screen.findByRole("option", { name: "App" });
  expect(select(text.defaultAgent).value).toBe("");
  expect(select(text.defaultProject).value).toBe("");
  f.profile.save.mockResolvedValueOnce({ ok: false, code: "storage" });
  await user.selectOptions(select(text.defaultAgent), "ada");
  await user.click(region(text.defaults).getByRole("button", { name: text.save }));
  expect((await region(text.defaults).findByRole("alert")).textContent).toBe(text.saveError);
  expect(select(text.defaultAgent).value).toBe("ada");
  await user.click(region(text.defaults).getByRole("button", { name: text.save }));
  await waitFor(() => expect(f.profileStore.current).toEqual({ defaultAgentId: "ada" }));
});

it("loads storage on first open, renders category totals, and retains the result on reopen", async () => {
  const f = await open();
  const pending = deferred<StorageResult<StorageUsage>>();
  f.profile.storage.mockReturnValueOnce(pending.promise);
  const live = summary(text.storage).parentElement!.querySelector('[aria-live="polite"]');
  expect(live).not.toBeNull();
  expect(live?.textContent).toBe("");
  await f.user.click(summary(text.storage));
  expect(await screen.findByText(text.storageLoading)).toBeTruthy();
  expect(screen.getByText(text.storageLoading)).toBe(live);
  await act(async () =>
    pending.resolve({
      ok: true,
      value: {
        sessions: 512,
        agents: 1229,
        projects: 0,
        teams: 1024,
        templates: 0,
        schedules: 0,
        workflows: 235,
        total: 3000,
      },
    }),
  );
  const table = within(await screen.findByRole("table", { name: text.storage }));
  expect(table.getAllByRole("row").map((row) => row.textContent)).toEqual([
    "Sessions512 B",
    "Agents1.2 KB",
    "Projects0 B",
    "Teams1.0 KB",
    "Templates0 B",
    "Schedules0 B",
    "Workflows235 B",
    "Total2.9 KB",
  ]);
  await f.user.click(summary(text.storage));
  await f.user.click(summary(text.storage));
  expect(f.profile.storage).toHaveBeenCalledOnce();
  expect(screen.queryByText(text.storageLoading)).toBeNull();
  expect(summary(text.storage).parentElement!.querySelector('[aria-live="polite"]')).toBe(live);
  expect(live?.textContent).toBe("");
});

it("reports storage failure and retries when requested", async () => {
  const f = await open();
  f.profile.storage.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(summary(text.storage));
  expect((await screen.findByRole("alert")).textContent).toBe(text.storageError);
  await f.user.click(button(S.common.retry));
  await screen.findByRole("table", { name: text.storage });
  expect(f.profile.storage).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(text.storageError)).toBeNull();
});

it.each(["done", "error", "cancel"])(
  "shows export busy and %s states without duplicate exports",
  async (outcome) => {
    const f = await open();
    const pending = deferred<StorageResult<ExportResult>>();
    f.profile.export.mockReturnValueOnce(pending.promise);
    const card = screen.getByRole("region", { name: text.export });
    const live = card.querySelector('[aria-live="polite"]');
    expect(live).not.toBeNull();
    expect(live?.textContent).toBe("");
    await f.user.dblClick(button(text.exportButton));
    expect(button(text.exporting).disabled).toBe(true);
    expect(f.profile.export).toHaveBeenCalledOnce();
    await act(async () =>
      pending.resolve(
        outcome === "error"
          ? { ok: false, code: "storage" }
          : { ok: true, value: { canceled: outcome === "cancel" } },
      ),
    );
    expect(button(text.exportButton).disabled).toBe(false);
    expect(!!screen.queryByText(text.exportDone)).toBe(outcome === "done");
    expect(!!screen.queryByText(text.exportError)).toBe(outcome === "error");
    expect(card.querySelector('[aria-live="polite"]')).toBe(live);
    expect(live?.textContent).toBe(outcome === "done" ? text.exportDone : "");
    if (outcome === "error")
      expect(region(text.export).getByRole("alert").textContent).toBe(text.exportError);
    await f.user.click(button(text.exportButton));
    await waitFor(() => expect(button(text.exportButton).disabled).toBe(false));
    expect(screen.queryByText(text.exportDone)).toBeNull();
    expect(screen.queryByText(text.exportError)).toBeNull();
    expect(card.querySelector('[aria-live="polite"]')).toBe(live);
    expect(live?.textContent).toBe("");
  },
);

it("shows the shortcuts as a table with kbd keys and a read-only hint", async () => {
  const f = await open();
  await f.user.click(summary(text.shortcuts));
  const table = screen.getByRole("table");
  const rows = within(table).getAllByRole("row");
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual([text.shortcutKey, text.shortcutAction]);
  expect(rows).toHaveLength(3);
  expect(rows[1].textContent).toBe("EnterSend message");
  expect(rows[2].textContent).toBe("Shift+EnterNew line");
  expect([...table.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([
    "Enter",
    "Shift",
    "Enter",
  ]);
  expect(screen.getByText(text.shortcutsV1)).toBeTruthy();
});

it("loads the app version and opens the fixed releases URL, with error feedback", async () => {
  const f = await open();
  await f.user.click(summary(text.version));
  await screen.findByText("0.1.0");
  await f.user.click(summary(text.version));
  await f.user.click(summary(text.version));
  expect(f.settings.info).toHaveBeenCalledOnce();
  expect(screen.getByText("0.1.0").closest("p")?.textContent).toBe(`${text.versionLabel} 0.1.0`);
  await f.user.click(button(text.releasesLink));
  expect(f.settings.openReleases).toHaveBeenCalledExactlyOnceWith();
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES_URL);
  f.settings.openReleases.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(button(text.releasesLink));
  expect((await screen.findByRole("alert")).textContent).toBe(text.releasesError);
});

it("allows retry after version info fails", async () => {
  const f = await open();
  f.settings.info.mockResolvedValueOnce({ ok: false, code: "storage" });
  await f.user.click(summary(text.version));
  await screen.findByText(text.versionError);
  await f.user.click(button(S.common.retry));
  await screen.findByText("0.1.0");
  expect(screen.queryByText(text.versionError)).toBeNull();
});
