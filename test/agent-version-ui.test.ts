// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement, useState } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AgentVersionHistory } from "../ui/src/agent-version-history";
import { App } from "../ui/src/App";
import { S } from "../src/strings.js";
import type { StorageResult } from "../src/storage-result.js";
import type { SavedAgent } from "../src/agents/agent.js";
import type { VersionDetail, VersionList } from "../src/agents/agent-versions.js";
import { agentInput, deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

const text = S.agents.versions;
function History({
  agent: initial,
  onSaved,
}: {
  agent: SavedAgent;
  onSaved: (saved: SavedAgent) => void;
}) {
  const [agent, setAgent] = useState(initial);
  return createElement(AgentVersionHistory, {
    agent,
    onSaved: (saved) => {
      setAgent(saved);
      onSaved(saved);
    },
  });
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  history.replaceState(null, "", "#/");
});
async function fixture() {
  const f = await installFakeBridge([
    savedAgent({
      harness: { does: "shared\nold instruction", always: "", never: "", communicates: "" },
    }),
  ]);
  let agent = (await f.store.get("ada"))!;
  agent = await f.store.save({
    ...agentInput(agent),
    harness: { ...agent.harness, does: "shared\nnew instruction" },
  });
  agent = await f.store.save({ ...agentInput(agent), skills: ["testing"] });
  const onSaved = vi.fn();
  return {
    ...f,
    agent,
    onSaved,
    user: userEvent.setup(),
    entries: (await f.store.versions("ada")).versions,
  };
}
async function expand(count = 3) {
  const summary = await screen.findByText(text.count(count));
  await userEvent.click(summary);
  return within(summary.closest("section")!);
}
const dialog = () => within(screen.getByRole("dialog", { name: text.changesTitle }));

it("starts collapsed with a count, then lists local dates, summaries and only non-save badges", async () => {
  const f = await fixture();
  await fs.rm(join(f.root, "agents", "ada", "versions"), { recursive: true });
  await f.store.save(
    { ...agentInput(f.agent), identity: { ...f.agent.identity, role: "Imported" } },
    undefined,
    { imported: true, contextFiles: [] },
  );
  const versions = (await f.store.versions("ada")).versions;
  const restored = await f.store.restore("ada", versions[1].file);
  render(createElement(History, { agent: restored, onSaved: f.onSaved }));
  const summary = await screen.findByText(text.count(3));
  expect(summary.closest("details")?.open).toBe(false);
  const history = await expand();
  expect(summary.closest("details")?.open).toBe(true);
  const rows = history.getAllByRole("button");
  expect(rows).toHaveLength(3);
  expect(history.getByText(text.reasons.restore)).toBeTruthy();
  expect(history.getByText(text.reasons.import)).toBeTruthy();
  expect(history.getByText(text.reasons.before)).toBeTruthy();
  expect(history.queryByText(text.reasons.save)).toBeNull();
  const first = (await f.store.versions("ada")).versions[0];
  expect(within(rows[0]).getByText(first.summary)).toBeTruthy();
  const time = rows[0].querySelector("time")!;
  expect(time.dateTime).toBe(first.savedAt);
  expect(time.textContent).toBe(
    new Date(first.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
  );
});

it("shows changed fields and accessible red and green diff lines in the dialog", async () => {
  const f = await fixture();
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[1]);
  expect(
    await dialog().findByRole("heading", { name: text.change.changed(S.harness.blocks.does) }),
  ).toBeTruthy();
  const removed = dialog().getByText("old instruction"),
    added = dialog().getByText("new instruction");
  expect(removed.classList.contains("session-compare-removed")).toBe(true);
  expect(added.classList.contains("session-compare-added")).toBe(true);
  expect(within(removed).getByText(text.removed).className).toBe("sr-only");
  expect(within(added).getByText(text.added).className).toBe("sr-only");
  expect(dialog().getByText("shared").classList.contains("session-compare-removed")).toBe(false);
  expect(dialog().getByRole("button", { name: text.restore })).toBeTruthy();
  await f.user.click(dialog().getAllByRole("button", { name: text.close })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("shows both texts and the hint when a text diff exceeds its bounds", async () => {
  const f = await fixture();
  const agent = await f.store.save({
    ...agentInput(f.agent),
    harness: { ...f.agent.harness, does: "long line\n".repeat(5001) },
  });
  render(createElement(History, { agent, onSaved: f.onSaved }));
  const history = await expand(4);
  await f.user.click(history.getAllByRole("button")[0]);
  expect(await dialog().findByText(text.tooLarge)).toBeTruthy();
  const texts = screen.getByRole("dialog").querySelectorAll("pre");
  expect(texts[0].textContent).toBe(f.agent.harness.does);
  expect(texts[1].textContent).toBe(agent.harness.does);
});

it("does not offer Restore for the latest version", async () => {
  const f = await fixture();
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[0]);
  await dialog().findByRole("heading", { name: text.change.added(text.fields.skills) });
  expect(dialog().queryByRole("button", { name: text.restore })).toBeNull();
});

it("confirms restore, refreshes the profile and history, and announces success politely", async () => {
  const f = await fixture();
  location.hash = "#/agents/ada";
  render(createElement(App));
  await screen.findByRole("heading", { name: "Ada", level: 1 });
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[2]);
  await f.user.click(await dialog().findByRole("button", { name: text.restore }));
  const confirmation = within(screen.getByRole("dialog", { name: text.restoreTitle }));
  expect(confirmation.getByText(text.restoreDescription)).toBeTruthy();
  expect(f.restore).not.toHaveBeenCalled();
  await f.user.click(confirmation.getByRole("button", { name: text.restore }));
  const status = (await screen.findByText(text.restored)).closest("[role=status]")!;
  expect(status.getAttribute("role")).toBe("status");
  expect(status.getAttribute("aria-live")).toBe("polite");
  await screen.findByText(text.count(4));
  expect(f.restore).toHaveBeenCalledExactlyOnceWith("ada", f.entries[2].file);
  expect(document.getElementById("agent-prompt")?.textContent).toContain("old instruction");
  expect(document.getElementById("agent-prompt")?.textContent).not.toContain("new instruction");
  expect(f.versions).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(document.activeElement).toBe(history.getAllByRole("button")[0]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("cancels confirmation without restoring", async () => {
  const f = await fixture();
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[2]);
  await f.user.click(await dialog().findByRole("button", { name: text.restore }));
  await f.user.click(
    within(screen.getByRole("dialog", { name: text.restoreTitle })).getByRole("button", {
      name: text.cancel,
    }),
  );
  expect(f.restore).not.toHaveBeenCalled();
  expect(f.onSaved).not.toHaveBeenCalled();
});

it("keeps the confirmation open with a safe restore error and permits retry", async () => {
  const f = await fixture();
  f.restore.mockResolvedValueOnce({ ok: false, code: "storage" });
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[2]);
  await f.user.click(await dialog().findByRole("button", { name: text.restore }));
  const confirmation = within(screen.getByRole("dialog", { name: text.restoreTitle }));
  await f.user.click(confirmation.getByRole("button", { name: text.restore }));
  expect(await confirmation.findByText(text.restoreError)).toBeTruthy();
  expect(f.onSaved).not.toHaveBeenCalled();
  await f.user.click(confirmation.getByRole("button", { name: text.restore }));
  await screen.findByText(text.restored);
  expect(f.onSaved).toHaveBeenCalledOnce();
});

it("shows loading, then a list error with Retry and a skipped-files note", async () => {
  const f = await fixture();
  const pending = deferred<StorageResult<VersionList>>();
  f.versions.mockReturnValueOnce(pending.promise);
  await fs.writeFile(
    join(f.root, "agents", "ada", "versions", "2020-01-01T00-00-00.000Z-abcd.json"),
    "bad",
  );
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  await f.user.click(screen.getByText(text.title));
  expect(screen.getByText(text.loading)).toBeTruthy();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(await screen.findByText(text.loadError)).toBeTruthy();
  await f.user.click(screen.getByRole("button", { name: text.retry }));
  await screen.findByText(text.count(3));
  expect(screen.getByText(text.skipped(1))).toBeTruthy();
  expect(f.versions).toHaveBeenCalledTimes(2);
});

it("offers Retry when a selected version cannot be read", async () => {
  const f = await fixture();
  f.version.mockResolvedValueOnce({ ok: false, code: "invalid" });
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[1]);
  expect(await dialog().findByText(text.detailError)).toBeTruthy();
  expect(dialog().queryByRole("button", { name: text.restore })).toBeNull();
  await f.user.click(dialog().getByRole("button", { name: text.retry }));
  expect(await dialog().findByText("new instruction")).toBeTruthy();
});

it("discards a late detail response after closing and selecting another version", async () => {
  const f = await fixture();
  const pending = deferred<StorageResult<VersionDetail>>();
  f.version.mockReturnValueOnce(pending.promise);
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[1]);
  expect(dialog().getByText(text.detailLoading)).toBeTruthy();
  await f.user.click(dialog().getAllByRole("button", { name: text.close })[0]);
  await f.user.click(history.getAllByRole("button")[0]);
  await dialog().findByRole("heading", { name: text.change.added(text.fields.skills) });
  const old = await f.store.version("ada", f.entries[1].file);
  await act(async () => pending.resolve({ ok: true, value: old }));
  expect(dialog().queryByText("old instruction")).toBeNull();
  expect(dialog().queryByRole("button", { name: text.restore })).toBeNull();
});

it("shows an empty history for a legacy agent", async () => {
  const f = await fixture();
  await fs.rm(join(f.root, "agents", "ada", "versions"), { recursive: true });
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  await expand(0);
  expect(screen.getByText(text.empty)).toBeTruthy();
});

it("announces two consecutive restores and clears the previous status while restoring", async () => {
  const f = await fixture();
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  async function restoreRow(index: number) {
    await f.user.click(history.getAllByRole("button")[index]);
    await f.user.click(await dialog().findByRole("button", { name: text.restore }));
    await f.user.click(
      within(screen.getByRole("dialog", { name: text.restoreTitle })).getByRole("button", {
        name: text.restore,
      }),
    );
  }
  await restoreRow(2);
  const firstAnnouncement = await screen.findByText(text.restored);
  await screen.findByText(text.count(4));
  const pending = deferred<StorageResult<SavedAgent>>();
  f.restore.mockReturnValueOnce(pending.promise);
  await restoreRow(1);
  expect(screen.queryByText(text.restored)).toBeNull();
  await act(async () =>
    pending.resolve({ ok: true, value: await f.store.restore("ada", f.entries[0].file) }),
  );
  const secondAnnouncement = await screen.findByText(text.restored);
  expect(secondAnnouncement).not.toBe(firstAnnouncement);
  await screen.findByText(text.count(5));
  await waitFor(() => expect(document.activeElement).toBe(history.getAllByRole("button")[0]));
  expect(f.versions).toHaveBeenCalledTimes(3);
  expect(f.onSaved).toHaveBeenCalledTimes(2);
});

it("announces a no-op restore clearly and falls back to the summary when the list is empty", async () => {
  const f = await fixture();
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  async function restoreOldest() {
    await f.user.click(history.getAllByRole("button").at(-1)!);
    await f.user.click(await dialog().findByRole("button", { name: text.restore }));
    await f.user.click(
      within(screen.getByRole("dialog", { name: text.restoreTitle })).getByRole("button", {
        name: text.restore,
      }),
    );
  }
  await restoreOldest();
  await screen.findByText(text.restored);
  await screen.findByText(text.count(4));
  f.versions.mockResolvedValueOnce({ ok: true, value: { versions: [], skipped: 0 } });
  await restoreOldest();
  await screen.findByText(text.alreadyInUse);
  expect(screen.queryByText(text.restored)).toBeNull();
  const summary = await screen.findByText(text.count(0));
  await waitFor(() => expect(document.activeElement).toBe(summary));
  expect((await f.store.versions("ada")).versions).toHaveLength(4);
});

it("clears restore status on reload and retry", async () => {
  const f = await fixture();
  const view = render(createElement(AgentVersionHistory, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[2]);
  await f.user.click(await dialog().findByRole("button", { name: text.restore }));
  await f.user.click(
    within(screen.getByRole("dialog", { name: text.restoreTitle })).getByRole("button", {
      name: text.restore,
    }),
  );
  await waitFor(() => expect(f.onSaved).toHaveBeenCalledOnce());
  const saved = f.onSaved.mock.calls[0][0] as SavedAgent;
  view.rerender(createElement(AgentVersionHistory, { agent: saved, onSaved: f.onSaved }));
  await screen.findByText(text.restored);
  f.versions.mockResolvedValueOnce({ ok: false, code: "storage" });
  view.rerender(
    createElement(AgentVersionHistory, {
      agent: { ...saved, updatedAt: "changed" },
      onSaved: f.onSaved,
    }),
  );
  await screen.findByText(text.loadError);
  expect(screen.queryByText(text.restored)).toBeNull();
  await f.user.click(screen.getByRole("button", { name: text.retry }));
  await screen.findByText(text.count(4));
  expect(screen.queryByText(text.restored)).toBeNull();
});

it("uses a neutral explanation when the earlier version is no longer available", async () => {
  const f = await fixture();
  const detail = await f.store.version("ada", f.entries[2].file);
  f.version.mockResolvedValueOnce({ ok: true, value: { ...detail, comparison: "unavailable" } });
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  await f.user.click(history.getAllByRole("button")[2]);
  await dialog().findByText(text.earlierUnavailable);
  expect(dialog().queryByText(text.noPrevious)).toBeNull();
});

it("formats restore summary dates in the renderer rather than displaying the main-process date", async () => {
  const f = await fixture();
  const restoredFrom = "2026-01-02T03:04:00.000Z";
  const entry = {
    ...f.entries[0],
    reason: "restore" as const,
    restoredFrom,
    summary: "Main process date",
  };
  f.versions.mockResolvedValueOnce({
    ok: true,
    value: { versions: [entry, ...f.entries.slice(1)], skipped: 0 },
  });
  render(createElement(History, { agent: f.agent, onSaved: f.onSaved }));
  const history = await expand();
  const expected = text.restoredFrom(text.date(restoredFrom));
  expect(history.getByText(expected)).toBeTruthy();
  expect(history.queryByText(entry.summary)).toBeNull();
  await f.user.click(history.getAllByRole("button")[0]);
  expect(dialog().getByText(text.datedSummary(text.date(entry.savedAt), expected))).toBeTruthy();
});
