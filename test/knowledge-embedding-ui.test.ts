// @vitest-environment jsdom
import fs from "node:fs/promises";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { KnowledgeBase } from "../ui/src/knowledge-base.js";
import { S } from "../src/strings.js";
import type { KnowledgeBaseStatus } from "../src/agents/knowledge-index.js";
import type { StorageResult } from "../src/storage-result.js";
import { deferred, savedAgent } from "./agent-fixtures.js";
import { installFakeBridge } from "./fake-bridge.js";

const text = S.knowledgeBase;
const finished = {
  state: "indexed" as const,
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
async function fixture(status: KnowledgeBaseStatus) {
  const f = await installFakeBridge([savedAgent()]);
  const docs = join(f.root, "docs");
  await fs.mkdir(docs);
  const agent = await f.store.setKnowledgeBase("ada", docs);
  f.knowledgeBaseFiles.mockResolvedValue({
    ok: true,
    value: { status: "ok", files: [], skipped: 0, truncated: false },
  });
  const check = deferred<StorageResult<KnowledgeBaseStatus>>();
  f.checkKnowledgeBase.mockReturnValueOnce(check.promise);
  render(createElement(KnowledgeBase, { agent, onSaved: vi.fn() }));
  await screen.findByText(text.empty);
  await act(async () => check.resolve({ ok: true, value: status }));
  return f;
}

it.each(["reading", "model", "embedding"] as const)(
  "shows the %s phase with an Indexing badge",
  async (phase) => {
    await fixture({ state: "indexing", phase, done: 2, total: 5 });
    expect(screen.getByText(text.indexing)).toBeTruthy();
    expect(screen.getByText(phase === "model" ? text.model : text[phase](2, 5))).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByRole("button", { name: text.reindex })).toBeNull();
  },
);
it("announces start and Indexed finish without announcing model or batch ticks", async () => {
  const f = await fixture({ state: "notIndexed" });
  act(() =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      state: "indexing",
      phase: "reading",
      done: 0,
      total: 4,
    }),
  );
  const live = screen.getByRole("status");
  expect(live.getAttribute("aria-live")).toBe("polite");
  for (const phase of ["reading", "model", "embedding"] as const) {
    for (const done of [0, 1, 4]) {
      act(() =>
        f.emitKnowledgeBaseChanged({ agentId: "ada", state: "indexing", phase, done, total: 4 }),
      );
      expect(live.textContent).toBe(text.indexingStarted);
    }
  }
  await act(async () => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  await screen.findByText(text.empty);
  expect(screen.getByText(text.indexed)).toBeTruthy();
  expect(screen.getByText(text.chunkSummary(12, 4))).toBeTruthy();
  expect(live.textContent).toBe("The knowledge base has been indexed.");
  expect(screen.getByRole("button", { name: text.reindex })).toBeTruthy();
});
it("keeps all summary notes on Indexed and uses the indexing hint", async () => {
  await fixture({ ...finished, noText: 1, tooLarge: 1, error: 1, truncated: true });
  for (const note of [
    text.hint,
    text.chunkSummary(12, 4),
    text.noText(1),
    text.tooLarge(1),
    text.readErrors(1),
    text.chunkLimit,
  ]) {
    expect(screen.getByText(note)).toBeTruthy();
  }
  expect(screen.queryByText(text.chunked)).toBeNull();
});
it("shows Chunked while vectors are missing without announcing a successful index", async () => {
  await fixture({ ...finished, state: "chunked" });
  expect(screen.getByText(text.chunked)).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
});
it.each([undefined, "download", "unavailable", "save"] as const)(
  "announces only an embedding error when indexing becomes Chunked (error: %s)",
  async (embedError) => {
    const f = await fixture({ state: "notIndexed" });
    act(() =>
      f.emitKnowledgeBaseChanged({
        agentId: "ada",
        state: "indexing",
        phase: "embedding",
        done: 0,
        total: 12,
      }),
    );
    const live = screen.getByRole("status");
    expect(live.textContent).toBe(text.indexingStarted);
    await act(async () =>
      f.emitKnowledgeBaseChanged({
        agentId: "ada",
        ...finished,
        state: "chunked",
        ...(embedError ? { embedError } : {}),
      }),
    );
    await screen.findByText(text.empty);
    expect(live.textContent).toBe(embedError ? text.embedError[embedError] : text.indexingStarted);
    expect(screen.getByText(text.chunked)).toBeTruthy();
    expect(f.knowledgeBaseFiles).toHaveBeenCalledTimes(2);
  },
);

it("shows the embed error, retries and recovers to Indexed", async () => {
  const f = await fixture({ ...finished, state: "chunked", embedError: "download" });
  expect(screen.getByText(text.chunked)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(text.embedError.download);
  f.reindexKnowledgeBase.mockResolvedValueOnce({
    ok: true,
    value: { state: "indexing", phase: "model", done: 0, total: 12 },
  });
  fireEvent.click(screen.getByRole("button", { name: text.reindex }));
  await screen.findByText(text.model);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(f.reindexKnowledgeBase).toHaveBeenCalledExactlyOnceWith("ada");
  await act(async () => f.emitKnowledgeBaseChanged({ agentId: "ada", ...finished }));
  await screen.findByText(text.empty);
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe(text.indexingFinished));
  expect(screen.getByText(text.indexed)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
it("updates an Indexed card when the shared worker becomes unavailable", async () => {
  const f = await fixture(finished);
  await act(async () =>
    f.emitKnowledgeBaseChanged({
      agentId: "ada",
      ...finished,
      state: "chunked",
      embedError: "unavailable",
    }),
  );
  await screen.findByText(text.empty);
  expect(screen.getByRole("alert").textContent).toBe(text.embedError.unavailable);
  expect(screen.getByText(text.chunked)).toBeTruthy();
  expect(screen.queryByText(text.indexed)).toBeNull();
});

it("shows downloading only when the model is missing from the cache", async () => {
  await fixture({ state: "indexing", phase: "model", downloading: true, done: 0, total: 1 });
  expect(screen.getByText(text.downloading)).toBeTruthy();
  expect(screen.queryByText(text.model)).toBeNull();
});
it.each(["download", "unavailable", "save"] as const)(
  "renders the %s error text on a silent initial status",
  async (embedError) => {
    await fixture({ ...finished, state: "chunked", embedError });
    expect(screen.getByRole("alert").textContent).toBe(text.embedError[embedError]);
    expect(screen.getByRole("status").textContent).toBe("");
  },
);
