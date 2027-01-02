// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KnowledgeBase } from "../ui/src/knowledge-base.js";
import { S } from "../src/strings.js";
import type { KnowledgeBaseStatus } from "../src/agents/knowledge-index.js";
import type { StorageResult } from "../src/storage-result.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";
const text = S.knowledgeBase;
const finished: KnowledgeBaseStatus = {
  state: "chunked",
  files: 4,
  chunks: 12,
  updatedAt: "2026-12-21T00:00:00.000Z",
  truncated: false,
  noText: 0,
  tooLarge: 0,
  error: 0,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
async function fixture(status: KnowledgeBaseStatus = { state: "notIndexed" }, folder = true) {
  const f = await installFakeBridge([savedAgent()]);
  const docs = join(f.root, "docs");
  await fs.mkdir(docs);
  const agent = folder ? await f.store.setKnowledgeBase("ada", docs) : (await f.store.get("ada"))!;
  f.checkKnowledgeBase.mockResolvedValue({ ok: true, value: status });
  const onSaved = vi.fn();
  const open = () => render(createElement(KnowledgeBase, { agent, onSaved }));
  return { ...f, agent, open, onSaved };
}
it("shows none without checking and shows not indexed with Reindex for a folder", async () => {
  const f = await fixture({ state: "none" }, false);
  const view = f.open();
  expect(screen.queryByText(text.notIndexed)).toBeNull();
  expect(f.checkKnowledgeBase).not.toHaveBeenCalled();
  view.unmount();
  const next = await fixture();
  next.open();
  expect(await screen.findByText(text.notIndexed)).toBeTruthy();
  expect(screen.getByRole("button", { name: text.reindex })).toBeTruthy();
  await waitFor(() => expect(next.checkKnowledgeBase).toHaveBeenCalledExactlyOnceWith("ada"));
});
it("shows progress and announces start and finish without announcing every tick", async () => {
  const f = await fixture();
  f.open();
  await screen.findByText(text.empty);
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 0,
      total: 4,
    }),
  );
  await screen.findByText(text.indexing);
  const live = screen.getByRole("status");
  expect(live.getAttribute("aria-live")).toBe("polite");
  expect(live.textContent).toBe(text.indexingStarted);
  expect(screen.getByText(text.reading(0, 4))).toBeTruthy();
  expect(screen.queryByRole("button", { name: text.reindex })).toBeNull();
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 3,
      total: 4,
    }),
  );
  expect(screen.getByText(text.reading(3, 4))).toBeTruthy();
  expect(live.textContent).toBe(text.indexingStarted);
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished, state: "indexed" }));
  expect(screen.getByText(text.indexed)).toBeTruthy();
  expect(live.textContent).toBe(text.indexingFinished);
  expect(screen.getByText(text.chunkSummary(12, 4))).toBeTruthy();
});
it("shows totals, all problem notes, truncation and problems next to files", async () => {
  const f = await fixture({ ...finished, noText: 1, tooLarge: 1, error: 1, truncated: true });
  f.knowledgeBaseFiles.mockResolvedValue({
    ok: true,
    value: {
      status: "ok",
      skipped: 0,
      truncated: false,
      files: (["noText", "tooLarge", "error", "ok"] as const).map((status, i) => ({
        path: `fake-${i}.txt`,
        size: 5,
        mtimeMs: 1,
        type: "txt",
        status,
      })),
    },
  });
  f.open();
  await screen.findByText(text.chunked);
  for (const note of [text.noText(1), text.tooLarge(1), text.readErrors(1), text.chunkLimit])
    expect(screen.getByText(note)).toBeTruthy();
  const rows = await screen.findAllByRole("listitem");
  for (const [i, problem] of ["noText", "tooLarge", "error"].entries()) {
    expect(
      within(rows[i]).getByText(text.fileProblems[problem as keyof typeof text.fileProblems]),
    ).toBeTruthy();
  }
  expect(rows[3].textContent).not.toContain("could not");
});
it("forces Reindex, suppresses duplicate clicks and shows Indexing", async () => {
  const f = await fixture(finished);
  f.open();
  await screen.findByText(text.chunked);
  const pending = deferred<StorageResult<KnowledgeBaseStatus>>();
  f.reindexKnowledgeBase.mockReturnValueOnce(pending.promise);
  const button = screen.getByRole("button", { name: text.reindex }) as HTMLButtonElement;
  button.focus();
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(f.reindexKnowledgeBase).toHaveBeenCalledExactlyOnceWith("ada");
  expect(button.disabled).toBe(true);
  await act(async () =>
    pending.resolve({
      ok: true,
      value: { state: "indexing", phase: "reading", done: 0, total: 4 },
    }),
  );
  expect(screen.getByText(text.indexing)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe(text.indexingStarted);
  expect(document.activeElement).toBe(screen.getByRole("status"));
});
it("shows a safe failure and Retry, then recovers", async () => {
  const f = await fixture({ state: "failed" });
  f.open();
  await screen.findByText(text.failed);
  expect(screen.getByRole("alert").textContent).toBe(text.indexError);
  f.reindexKnowledgeBase.mockResolvedValueOnce({
    ok: true,
    value: { state: "indexing", phase: "reading", done: 0, total: 1 },
  });
  fireEvent.click(screen.getByRole("button", { name: S.common.retry }));
  await screen.findByText(text.indexing);
  expect(f.reindexKnowledgeBase).toHaveBeenCalledExactlyOnceWith("ada");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("status"));
});
it("maps rejected checks and retries to a safe failure", async () => {
  const f = await fixture();
  f.checkKnowledgeBase.mockRejectedValueOnce(new Error("fake private details"));
  f.open();
  await screen.findByText(text.failed);
  f.reindexKnowledgeBase.mockResolvedValueOnce({ ok: false, code: "storage" });
  fireEvent.click(screen.getByRole("button", { name: S.common.retry }));
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: S.common.retry }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  expect(screen.getByRole("alert").textContent).toBe(text.indexError);
  expect(screen.queryByText("fake private details")).toBeNull();
});
it("ignores another agent, unsubscribes on unmount and ignores stale checks", async () => {
  const f = await fixture();
  const pending = deferred<StorageResult<KnowledgeBaseStatus>>();
  f.checkKnowledgeBase.mockReturnValueOnce(pending.promise);
  const view = f.open();
  act(() => f.emitKnowledgeBaseChanged({ agentId: "other", ...finished }));
  expect(screen.queryByText(text.chunked)).toBeNull();
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 1,
      total: 4,
    }),
  );
  await act(async () => pending.resolve({ ok: true, value: { state: "notIndexed" } }));
  expect(screen.getByText(text.indexing)).toBeTruthy();
  view.unmount();
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  expect(screen.queryByText(text.chunked)).toBeNull();
});
it("ignores a stale Reindex response after the final event", async () => {
  const f = await fixture();
  f.open();
  await screen.findByText(text.empty);
  const pending = deferred<StorageResult<KnowledgeBaseStatus>>();
  f.reindexKnowledgeBase.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: text.reindex }));
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  await act(async () =>
    pending.resolve({
      ok: true,
      value: { state: "indexing", phase: "reading", done: 0, total: 4 },
    }),
  );
  expect(screen.getByText(text.chunked)).toBeTruthy();
  expect(screen.queryByText(text.indexing)).toBeNull();
});

it.each([
  finished,
  { ...finished, state: "indexed" } as KnowledgeBaseStatus,
  { state: "indexing", phase: "reading", done: 1, total: 4 } as KnowledgeBaseStatus,
])("sets the initial %j baseline silently on every visit", async (initial) => {
  const f = await fixture(initial);
  for (let visit = 0; visit < 2; visit++) {
    const view = f.open();
    await screen.findByText(text.empty);
    expect(screen.getByRole("status").textContent).toBe("");
    act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...initial }));
    await screen.findByText(text.empty);
    expect(screen.getByRole("status").textContent).toBe("");
    view.unmount();
  }
});
it("announces failure only after indexing and preserves it during listing loading", async () => {
  const f = await fixture();
  f.open();
  await screen.findByText(text.empty);
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  expect(screen.getByRole("status").textContent).not.toBe(text.indexingFinished);
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 0,
      total: 1,
    }),
  );
  expect(screen.getByRole("status").textContent).toBe(text.indexingStarted);
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", state: "failed" }));
  expect(screen.getByRole("status").textContent).toBe(text.indexError);
});
it("ignores a pending Reindex response after the folder changes", async () => {
  const f = await fixture(finished);
  const view = f.open();
  await screen.findByText(text.chunked);
  const pending = deferred<StorageResult<KnowledgeBaseStatus>>();
  f.reindexKnowledgeBase.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: text.reindex }));
  f.checkKnowledgeBase.mockResolvedValue({ ok: true, value: { state: "notIndexed" } });
  view.rerender(
    createElement(KnowledgeBase, {
      agent: { ...f.agent, knowledgeBase: { folder: join(f.root, "other") } },
      onSaved: f.onSaved,
    }),
  );
  await screen.findByText(text.notIndexed);
  await act(async () =>
    pending.resolve({
      ok: true,
      value: { state: "indexing", phase: "reading", done: 0, total: 4 },
    }),
  );
  expect(screen.getByText(text.notIndexed)).toBeTruthy();
});

it("removes the truncation note when a later index fits below the cap", async () => {
  const f = await fixture({ ...finished, truncated: true });
  f.open();
  await screen.findByText(text.chunkLimit);
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 0,
      total: 4,
    }),
  );
  act(() => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  expect(screen.queryByText(text.chunkLimit)).toBeNull();
  expect(screen.getByText(text.chunkSummary(12, 4))).toBeTruthy();
});
