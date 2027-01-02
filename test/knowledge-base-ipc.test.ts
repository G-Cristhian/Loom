import { fakeEmbedder } from "./knowledge-embed-fixtures.js";
import type { KnowledgeBaseStatus } from "../src/agents/knowledge-index.js";
import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { S } from "../src/strings.js";
import { draft, fakeKeychain, ipcFixture } from "./agent-fixtures.js";

let root: string, store: AgentFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-kb-ipc-"));
  store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const channels = [
  "chooseKnowledgeBase",
  "removeKnowledgeBase",
  "knowledgeBaseFiles",
  "knowledgeBaseStatus",
  "checkKnowledgeBase",
  "reindexKnowledgeBase",
];

it.each(channels)(
  "validates the id and argument count for %s before opening a dialog or listing files",
  async (channel) => {
    const f = ipcFixture({ store });
    const list = vi.spyOn(fs, "opendir"),
      change = vi.spyOn(store, "setKnowledgeBase");
    const write = vi.spyOn(fs, "writeFile");
    for (const args of [[], [null], ["../bad"], [["ada"]], ["missing"], ["ada", root]]) {
      expect(await f.invoke(`agents:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
    }
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    if (channel !== "removeKnowledgeBase") expect(change).not.toHaveBeenCalled();
  },
);

it.each(["sender", "frame", "destroyed"])("rejects requests from an untrusted %s", async (kind) => {
  const f = ipcFixture({ store });
  if (kind === "sender") Object.assign(f.event, { sender: {} });
  if (kind === "frame") Object.assign(f.event, { senderFrame: {} });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  const get = vi.spyOn(store, "get");
  for (const channel of channels)
    expect(await f.invoke(`agents:${channel}`, "ada")).toEqual({ ok: false, code: "invalid" });
  expect(get).not.toHaveBeenCalled();
  expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
});

it("opens a directory dialog, saves the selected path, lists metadata and removes the folder", async () => {
  const f = ipcFixture({ store });
  const folder = join(root, "docs");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "note.md"), "abc");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toMatchObject({
    ok: true,
    value: { knowledgeBase: { folder } },
  });
  expect(f.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(f.window, {
    title: S.knowledgeBase.dialogTitle,
    properties: ["openDirectory"],
  });
  const history = await store.versions("ada");
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({
    ok: true,
    value: {
      status: "ok",
      files: [{ path: "note.md", size: 3, mtimeMs: expect.any(Number), type: "md" }],
      skipped: 0,
      truncated: false,
    },
  });
  expect(await store.versions("ada")).toEqual(history);
  const removed = await f.invoke("agents:removeKnowledgeBase", "ada");
  expect(removed.ok).toBe(true);
  if (removed.ok) expect(removed.value).not.toHaveProperty("knowledgeBase");
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({
    ok: true,
    value: { status: "missing" },
  });
  expect(await fs.readFile(join(folder, "note.md"), "utf8")).toBe("abc");
});

it.each([
  { hasFolder: false, canceled: true },
  { hasFolder: true, canceled: true },
  { hasFolder: false, canceled: false },
  { hasFolder: true, canceled: false },
])("cancel or empty selection returns the unchanged agent: %j", async ({ hasFolder, canceled }) => {
  if (hasFolder) await store.setKnowledgeBase("ada", join(root, "docs"));
  const f = ipcFixture({ store });
  const before = await store.get("ada"),
    history = await store.versions("ada");
  const write = vi.spyOn(fs, "writeFile");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled, filePaths: canceled ? [root] : [] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toEqual({ ok: true, value: before });
  expect(write).not.toHaveBeenCalled();
  expect(await store.versions("ada")).toEqual(history);
});

it.each([["relative"], ["//host/share"], ["/bad\0path"]])(
  "validates picked paths %# in main",
  async (...filePaths) => {
    const f = ipcFixture({ store });
    const realpath = vi.spyOn(fs, "realpath");
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths });
    expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toEqual({
      ok: false,
      code: "invalid",
    });
    expect(await store.get("ada")).not.toHaveProperty("knowledgeBase");
    expect(realpath).not.toHaveBeenCalled();
  },
);

it("resolves a picked symlink before saving and listing the folder", async () => {
  const folder = join(root, "docs"),
    link = join(root, "link");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "note.md"), "abc");
  await fs.symlink(folder, link);
  const realFolder = await fs.realpath(folder);
  const f = ipcFixture({ store });
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [link] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toMatchObject({
    ok: true,
    value: { knowledgeBase: { folder: realFolder } },
  });
  expect((await store.get("ada"))?.knowledgeBase).toEqual({ folder: realFolder });
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({
    ok: true,
    value: {
      status: "ok",
      files: [{ path: "note.md", size: 3, mtimeMs: expect.any(Number), type: "md" }],
      skipped: 0,
      truncated: false,
    },
  });
});

it("reports missing folders and maps listing errors to a safe storage error", async () => {
  const f = ipcFixture({ store });
  await store.setKnowledgeBase("ada", join(root, "missing"));
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({
    ok: true,
    value: { status: "missing" },
  });
  await store.setKnowledgeBase("ada", root);
  vi.spyOn(fs, "opendir").mockRejectedValueOnce(new Error("private details"));
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({
    ok: false,
    code: "storage",
  });
});

it("returns status shapes, requests checks and forces Retry through validated IPC", async () => {
  const knowledge = {
    status: vi.fn<() => Promise<KnowledgeBaseStatus>>(async () => ({ state: "notIndexed" })),
    check: vi.fn(async () => ({
      state: "indexing" as const,
      phase: "reading" as const,
      done: 0,
      total: 1,
    })),
  };
  const f = ipcFixture({ store, knowledge });
  expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toEqual({
    ok: true,
    value: { state: "none" },
  });
  expect(knowledge.status).not.toHaveBeenCalled();
  await store.setKnowledgeBase("ada", join(root, "docs"));
  expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toEqual({
    ok: true,
    value: { state: "notIndexed" },
  });
  expect(await f.invoke("agents:checkKnowledgeBase", "ada")).toEqual({
    ok: true,
    value: { state: "indexing", phase: "reading", done: 0, total: 1 },
  });
  expect(knowledge.check).toHaveBeenLastCalledWith("ada", false);
  await f.invoke("agents:reindexKnowledgeBase", "ada");
  expect(knowledge.check).toHaveBeenLastCalledWith("ada", true);
  const status = {
    state: "chunked",
    files: 4,
    chunks: 2,
    updatedAt: new Date().toISOString(),
    truncated: true,
    noText: 1,
    tooLarge: 1,
    error: 1,
  };
  knowledge.status.mockResolvedValueOnce(status as KnowledgeBaseStatus);
  expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toEqual({ ok: true, value: status });
  for (const value of [
    { ...status, state: "indexed" },
    { ...status, embedError: "download" },
    { ...status, embedError: "unavailable" },
    { ...status, embedError: "save" },
    { state: "indexing", phase: "model", done: 0, total: 1000 },
    { state: "indexing", phase: "embedding", done: 32, total: 1000 },
  ]) {
    knowledge.status.mockResolvedValueOnce(value as KnowledgeBaseStatus);
    expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toEqual({ ok: true, value });
  }
  knowledge.status.mockResolvedValueOnce({ state: "failed" });
  expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toEqual({
    ok: true,
    value: { state: "failed" },
  });
});

it("attaches cached per-file problems only while the metadata still matches", async () => {
  const { buildKnowledgeIndex } = await import("../src/knowledge-index.js");
  const folder = join(root, "docs");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "empty.txt"), " ");
  await store.setKnowledgeBase("ada", folder);
  await store.writeKnowledgeIndex("ada", await buildKnowledgeIndex(folder), () => true);
  const f = ipcFixture({ store });
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toMatchObject({
    ok: true,
    value: { files: [{ path: "empty.txt", status: "noText" }] },
  });
  await fs.writeFile(join(folder, "empty.txt"), "A fictional paper boat.");
  const result = await f.invoke<import("../src/agents/knowledge-base.js").KnowledgeBaseListing>(
    "agents:knowledgeBaseFiles",
    "ada",
  );
  if (!result.ok || result.value.status !== "ok") throw new Error("Expected listing");
  expect(result.value.files[0].status).toBeUndefined();
});

it.each([false, true])(
  "checks again without resetting when the picker selects the current real folder (symlink: %s)",
  async (symlink) => {
    const folder = join(root, "docs");
    await fs.mkdir(folder);
    await store.setKnowledgeBase("ada", await fs.realpath(folder));
    const { buildKnowledgeIndex } = await import("../src/knowledge-index.js");
    const index = await buildKnowledgeIndex(folder);
    await store.writeKnowledgeIndex("ada", index, () => true);
    const changed = vi.fn();
    store.onKnowledgeBaseChanged(changed);
    const picked = symlink ? join(root, "link") : folder;
    if (symlink) await fs.symlink(folder, picked);
    const knowledge = {
      status: vi.fn(),
      check: vi.fn(async () => ({ state: "notIndexed" as const })),
    };
    const f = ipcFixture({ store, knowledge });
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [picked] });
    expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toMatchObject({
      ok: true,
      value: { knowledgeBase: { folder: await fs.realpath(folder) } },
    });
    expect(knowledge.check).toHaveBeenCalledExactlyOnceWith("ada");
    expect(changed).not.toHaveBeenCalled();
    expect(await store.readKnowledgeIndex("ada")).toEqual(index);
  },
);

it("reads the agent once per status call and reuses the parsed index for status and files", async () => {
  const { KnowledgeJobs } = await import("../src/knowledge-jobs.js");
  const { buildKnowledgeIndex } = await import("../src/knowledge-index.js");
  const folder = join(root, "docs");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "empty.txt"), " ");
  await store.setKnowledgeBase("ada", folder);
  await store.writeKnowledgeIndex("ada", await buildKnowledgeIndex(folder), () => true);
  store = new AgentFileStore(root, fakeKeychain(), root);
  const knowledge = new KnowledgeJobs(store, fakeEmbedder()),
    f = ipcFixture({ store, knowledge });
  const get = vi.spyOn(store, "get"),
    read = vi.spyOn(fs, "readFile");
  try {
    for (let n = 0; n < 2; n++) {
      expect(await f.invoke("agents:knowledgeBaseStatus", "ada")).toMatchObject({
        ok: true,
        value: { state: "chunked", noText: 1 },
      });
      expect(get).toHaveBeenCalledTimes(n + 1);
    }
    expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toMatchObject({
      ok: true,
      value: { files: [{ status: "noText" }] },
    });
    expect(read.mock.calls.filter(([path]) => String(path).endsWith("chunks.json"))).toHaveLength(
      1,
    );
  } finally {
    await knowledge.close();
  }
});
