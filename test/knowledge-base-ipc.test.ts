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
  store = new AgentFileStore(root, fakeKeychain(), root); await store.initialize(); await store.save(draft());
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const channels = ["chooseKnowledgeBase", "removeKnowledgeBase", "knowledgeBaseFiles"];

it.each(channels)("validates the id and argument count for %s before opening a dialog or listing files", async (channel) => {
  const f = ipcFixture({ store });
  const list = vi.spyOn(fs, "opendir"), change = vi.spyOn(store, "setKnowledgeBase");
  const write = vi.spyOn(fs, "writeFile");
  for (const args of [[], [null], ["../bad"], [["ada"]], ["missing"], ["ada", root]]) {
    expect(await f.invoke(`agents:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
  }
  expect(f.dialog.showOpenDialog).not.toHaveBeenCalled(); expect(list).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  if (channel !== "removeKnowledgeBase") expect(change).not.toHaveBeenCalled();
});

it.each(["sender", "frame", "destroyed"])("rejects requests from an untrusted %s", async (kind) => {
  const f = ipcFixture({ store });
  if (kind === "sender") Object.assign(f.event, { sender: {} });
  if (kind === "frame") Object.assign(f.event, { senderFrame: {} });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  const get = vi.spyOn(store, "get");
  for (const channel of channels) expect(await f.invoke(`agents:${channel}`, "ada")).toEqual({ ok: false, code: "invalid" });
  expect(get).not.toHaveBeenCalled(); expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
});

it("opens a directory dialog, saves the selected path, lists metadata and removes the folder", async () => {
  const f = ipcFixture({ store });
  const folder = join(root, "docs"); await fs.mkdir(folder); await fs.writeFile(join(folder, "note.md"), "abc");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [folder] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toMatchObject({ ok: true, value: { knowledgeBase: { folder } } });
  expect(f.dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(f.window, { title: S.knowledgeBase.dialogTitle, properties: ["openDirectory"] });
  const history = await store.versions("ada");
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({ ok: true, value: {
    status: "ok", files: [{ path: "note.md", size: 3, type: "md" }], skipped: 0, truncated: false,
  } });
  expect(await store.versions("ada")).toEqual(history);
  const removed = await f.invoke("agents:removeKnowledgeBase", "ada");
  expect(removed.ok).toBe(true); if (removed.ok) expect(removed.value).not.toHaveProperty("knowledgeBase");
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({ ok: true, value: { status: "missing" } });
  expect(await fs.readFile(join(folder, "note.md"), "utf8")).toBe("abc");
});

it.each([
  { hasFolder: false, canceled: true }, { hasFolder: true, canceled: true },
  { hasFolder: false, canceled: false }, { hasFolder: true, canceled: false },
])("cancel or empty selection returns the unchanged agent: %j", async ({ hasFolder, canceled }) => {
  if (hasFolder) await store.setKnowledgeBase("ada", join(root, "docs"));
  const f = ipcFixture({ store });
  const before = await store.get("ada"), history = await store.versions("ada");
  const write = vi.spyOn(fs, "writeFile");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled, filePaths: canceled ? [root] : [] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toEqual({ ok: true, value: before });
  expect(write).not.toHaveBeenCalled(); expect(await store.versions("ada")).toEqual(history);
});

it.each([["relative"], ["//host/share"], ["/bad\0path"]])("validates picked paths %# in main", async (...filePaths) => {
  const f = ipcFixture({ store });
  const realpath = vi.spyOn(fs, "realpath");
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toEqual({ ok: false, code: "invalid" });
  expect(await store.get("ada")).not.toHaveProperty("knowledgeBase");
  expect(realpath).not.toHaveBeenCalled();
});

it("resolves a picked symlink before saving and listing the folder", async () => {
  const folder = join(root, "docs"), link = join(root, "link");
  await fs.mkdir(folder); await fs.writeFile(join(folder, "note.md"), "abc");
  await fs.symlink(folder, link);
  const realFolder = await fs.realpath(folder);
  const f = ipcFixture({ store });
  f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [link] });
  expect(await f.invoke("agents:chooseKnowledgeBase", "ada")).toMatchObject({ ok: true, value: { knowledgeBase: { folder: realFolder } } });
  expect((await store.get("ada"))?.knowledgeBase).toEqual({ folder: realFolder });
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({ ok: true, value: {
    status: "ok", files: [{ path: "note.md", size: 3, type: "md" }], skipped: 0, truncated: false,
  } });
});

it("reports missing folders and maps listing errors to a safe storage error", async () => {
  const f = ipcFixture({ store });
  await store.setKnowledgeBase("ada", join(root, "missing"));
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({ ok: true, value: { status: "missing" } });
  await store.setKnowledgeBase("ada", root);
  vi.spyOn(fs, "opendir").mockRejectedValueOnce(new Error("private details"));
  expect(await f.invoke("agents:knowledgeBaseFiles", "ada")).toEqual({ ok: false, code: "storage" });
});
