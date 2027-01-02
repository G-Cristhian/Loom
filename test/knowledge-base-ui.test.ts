// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../ui/src/App";
import type { KnowledgeBaseListing } from "../src/agents/knowledge-base.js";
import type { StorageResult } from "../src/storage-result.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

const text = S.knowledgeBase;
const card = () => within(screen.getByRole("region", { name: text.title }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "#/");
});

async function fixture(hasFolder = false) {
  const f = await installFakeBridge([savedAgent()]);
  const folder = join(f.root, "docs");
  await fs.mkdir(folder);
  if (hasFolder) await f.store.setKnowledgeBase("ada", folder);
  const open = async () => {
    location.hash = "#/agents/ada";
    render(createElement(App));
    await screen.findByRole("region", { name: text.title });
  };
  return { ...f, folder, open, user: userEvent.setup() };
}

it("shows the hint and Choose folder after pinned files, with no listing request until a folder is set", async () => {
  const f = await fixture();
  await f.open();
  expect(card().getByText(text.hint)).toBeTruthy();
  expect(card().getByRole("button", { name: text.choose })).toBeTruthy();
  expect(card().queryByText(text.notIndexed)).toBeNull();
  expect(f.knowledgeBaseFiles).not.toHaveBeenCalled();
  const titles = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
  expect(titles[titles.indexOf(S.contextFiles.title) + 1]).toBe(text.title);
  await f.user.click(card().getByRole("button", { name: text.choose }));
  await waitFor(() => expect(f.chooseKnowledgeBase).toHaveBeenCalledOnce());
  expect(card().getByRole("status").textContent).toBe("");
  expect(f.knowledgeBaseFiles).not.toHaveBeenCalled();
});

it("chooses and changes the folder, refreshes the list, and politely announces each saved change", async () => {
  const f = await fixture();
  await f.open();
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [f.folder] });
  await f.user.click(card().getByRole("button", { name: text.choose }));
  expect(await card().findByText(text.empty)).toBeTruthy();
  expect(card().getByText(f.folder)).toBeTruthy();
  expect(card().getByText(text.notIndexed)).toBeTruthy();
  expect(card().getByRole("status").textContent).toBe(text.saved);
  expect(card().getByRole("status").getAttribute("aria-live")).toBe("polite");
  const other = join(f.root, "books");
  await fs.mkdir(other);
  await fs.writeFile(join(other, "guide.PDF"), "abc");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [other] });
  await f.user.click(card().getByRole("button", { name: text.change }));
  expect(await card().findByText("guide.PDF")).toBeTruthy();
  expect(card().getByText("3 B")).toBeTruthy();
  expect(card().queryByText(text.empty)).toBeNull();
  expect(card().queryByText(f.folder)).toBeNull();
  expect(card().getByRole("status").textContent).toBe(text.saved);
  expect(f.knowledgeBaseFiles).toHaveBeenCalledTimes(2);
  cleanup();
  await f.open();
  expect(await card().findByText("guide.PDF")).toBeTruthy();
});

it("shows relative paths, readable sizes and types, skipped counts and the 500-file note", async () => {
  const f = await fixture(true);
  const files = Array.from({ length: 500 }, (_, i) => ({
    path: `nested/file-${i}.docx`,
    size: 1536,
    mtimeMs: 0,
    type: "docx" as const,
  }));
  files[1].size = 1024 * 1024;
  f.knowledgeBaseFiles.mockResolvedValueOnce({
    ok: true,
    value: { status: "ok", files, skipped: 7, truncated: true },
  });
  await f.open();
  await card().findByText(text.truncated);
  expect(card().getAllByRole("listitem")).toHaveLength(500);
  expect(card().getByText(text.skipped(7))).toBeTruthy();
  const row = within(card().getAllByRole("listitem")[0]);
  expect(row.getByText("nested/file-0.docx")).toBeTruthy();
  expect(row.getByText("1.5 KB")).toBeTruthy();
  expect(row.getByText("Word (.docx)")).toBeTruthy();
  expect(card().getByText("1 MB")).toBeTruthy();
});

it("reports a visit limit without claiming an empty folder or 500 displayed files", async () => {
  const f = await fixture(true);
  f.knowledgeBaseFiles.mockResolvedValueOnce({
    ok: true,
    value: { status: "ok", files: [], skipped: 1, truncated: true },
  });
  await f.open();
  expect(await card().findByText(text.visitLimit)).toBeTruthy();
  expect(card().getByText("1 other file was skipped.")).toBeTruthy();
  expect(card().queryByText(text.empty)).toBeNull();
  expect(card().queryByText(text.truncated)).toBeNull();
});

it("shows the missing-folder message and retries after the folder is restored, keeping focus", async () => {
  const f = await fixture(true);
  await fs.rmdir(f.folder);
  await f.open();
  expect(await card().findByText(text.missing)).toBeTruthy();
  expect(card().getByText(f.folder)).toBeTruthy();
  expect(card().getByRole("button", { name: text.change })).toBeTruthy();
  expect(card().getByRole("button", { name: text.remove })).toBeTruthy();
  expect(card().getByText(text.notIndexed)).toBeTruthy();
  expect(card().queryByText(text.empty)).toBeNull();
  await fs.mkdir(f.folder);
  await f.user.click(card().getByRole("button", { name: S.common.retry }));
  expect(await card().findByText(text.empty)).toBeTruthy();
  expect(document.activeElement).toBe(card().getByRole("status"));
  expect(card().queryByRole("button", { name: S.common.retry })).toBeNull();
  expect(f.knowledgeBaseFiles).toHaveBeenCalledTimes(2);
});

it("shows loading, then a safe listing error and a working Retry", async () => {
  const f = await fixture(true);
  const pending = deferred<StorageResult<KnowledgeBaseListing>>();
  f.knowledgeBaseFiles.mockReturnValueOnce(pending.promise);
  await f.open();
  expect(card().getByText(text.loading)).toBeTruthy();
  expect(card().queryByText(text.empty)).toBeNull();
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(card().getByRole("alert").textContent).toBe(text.loadError);
  expect(card().queryByText(text.loading)).toBeNull();
  const retried = deferred<StorageResult<KnowledgeBaseListing>>();
  f.knowledgeBaseFiles.mockReturnValueOnce(retried.promise);
  card().getByRole("button", { name: S.common.retry }).focus();
  await f.user.keyboard("{Enter}");
  expect(card().getByRole("status").textContent).toBe(text.loading);
  expect(document.activeElement).toBe(card().getByRole("status"));
  expect(card().queryByRole("button", { name: S.common.retry })).toBeNull();
  await act(async () =>
    retried.resolve({ ok: true, value: { status: "ok", files: [], skipped: 0, truncated: false } }),
  );
  expect(await card().findByText(text.empty)).toBeTruthy();
  expect(card().queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(card().getByRole("status"));
  expect(f.knowledgeBaseFiles).toHaveBeenCalledTimes(2);
});

it("confirms removal, supports cancel, returns focus to Choose folder and announces removal", async () => {
  const f = await fixture(true);
  await fs.writeFile(join(f.folder, "note.txt"), "keep");
  await f.open();
  await card().findByText("note.txt");
  const remove = card().getByRole("button", { name: text.remove });
  await f.user.click(remove);
  let dialog = within(screen.getByRole("dialog", { name: text.removeTitle }));
  expect(dialog.getByText(text.removeDescription)).toBeTruthy();
  expect(f.removeKnowledgeBase).not.toHaveBeenCalled();
  await f.user.click(dialog.getByRole("button", { name: text.cancel }));
  await waitFor(() => expect(document.activeElement).toBe(remove));
  expect(f.removeKnowledgeBase).not.toHaveBeenCalled();
  await f.user.click(remove);
  dialog = within(screen.getByRole("dialog", { name: text.removeTitle }));
  await f.user.click(dialog.getByRole("button", { name: text.remove }));
  const choose = await card().findByRole("button", { name: text.choose });
  await waitFor(() => expect(document.activeElement).toBe(choose));
  expect(card().getByRole("status").textContent).toBe(text.removed);
  expect(card().queryByText(f.folder)).toBeNull();
  expect(card().queryByText(text.notIndexed)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(f.removeKnowledgeBase).toHaveBeenCalledExactlyOnceWith("ada");
  expect(await f.store.get("ada")).not.toHaveProperty("knowledgeBase");
  expect(await fs.readFile(join(f.folder, "note.txt"), "utf8")).toBe("keep");
});

it("keeps the confirmation open after removal fails and lets the user retry", async () => {
  const f = await fixture(true);
  await f.open();
  await card().findByText(text.empty);
  await f.user.click(card().getByRole("button", { name: text.remove }));
  f.removeKnowledgeBase.mockResolvedValueOnce({ ok: false, code: "storage" });
  const dialog = within(screen.getByRole("dialog"));
  await f.user.click(dialog.getByRole("button", { name: text.remove }));
  expect((await dialog.findByRole("alert")).textContent).toBe(text.removeError);
  expect((await f.store.get("ada"))?.knowledgeBase?.folder).toBe(f.folder);
  await f.user.click(dialog.getByRole("button", { name: text.remove }));
  expect(await card().findByRole("button", { name: text.choose })).toBeTruthy();
  expect(f.removeKnowledgeBase).toHaveBeenCalledTimes(2);
});

it("guards duplicate picker clicks, shows a safe save error and allows retry", async () => {
  const f = await fixture();
  await f.open();
  const pending = deferred<StorageResult<ReturnType<typeof savedAgent>>>();
  f.chooseKnowledgeBase.mockReturnValueOnce(pending.promise);
  const choose = card().getByRole("button", { name: text.choose }) as HTMLButtonElement;
  act(() => {
    fireEvent.click(choose);
    fireEvent.click(choose);
  });
  expect(f.chooseKnowledgeBase).toHaveBeenCalledOnce();
  expect(choose.disabled).toBe(true);
  await act(async () => pending.resolve({ ok: false, code: "storage" }));
  expect(card().getByRole("alert").textContent).toBe(text.chooseError);
  expect(choose.disabled).toBe(false);
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [f.folder] });
  await f.user.click(choose);
  expect(await card().findByText(text.empty)).toBeTruthy();
  expect(card().queryByRole("alert")).toBeNull();
});

it("keeps the folder and list when Change folder is canceled", async () => {
  const f = await fixture(true);
  await f.open();
  await card().findByText(text.empty);
  await f.user.click(card().getByRole("button", { name: text.change }));
  await waitFor(() =>
    expect((card().getByRole("button", { name: text.change }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect(card().getByText(f.folder)).toBeTruthy();
  expect(card().getByText(text.empty)).toBeTruthy();
  expect(card().getByRole("status").textContent).toBe("");
  expect(f.knowledgeBaseFiles).toHaveBeenCalledOnce();
});

it("ignores a stale listing after changing folders", async () => {
  const f = await fixture(true);
  const pending = deferred<StorageResult<KnowledgeBaseListing>>();
  f.knowledgeBaseFiles.mockReturnValueOnce(pending.promise);
  await f.open();
  expect(card().getByText(text.loading)).toBeTruthy();
  const next = join(f.root, "next");
  await fs.mkdir(next);
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [next] });
  await f.user.click(card().getByRole("button", { name: text.change }));
  await card().findByText(text.empty);
  await act(async () => pending.resolve({ ok: true, value: { status: "missing" } }));
  expect(card().queryByText(text.missing)).toBeNull();
  expect(card().getByText(text.empty)).toBeTruthy();
  expect(card().getByText(next)).toBeTruthy();
});

it("edits the knowledge search choice when a folder is configured", async () => {
  const f = await fixture(true);
  await f.open();
  await f.user.click(screen.getByRole("link", { name: S.common.editAgent }));
  const select = await screen.findByLabelText(text.searchLabel);
  expect((select as HTMLSelectElement).value).toBe("every");
  await f.user.selectOptions(select, "first");
  await f.user.click(screen.getByRole("button", { name: S.edit.save }));
  await waitFor(async () => expect((await f.store.get("ada"))?.knowledgeSearch).toBe("first"));
});
