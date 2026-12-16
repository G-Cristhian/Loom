import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { MAX_CONTEXT_BYTES, MAX_CONTEXT_FILES, validateContextFiles } from "../src/context-files.js";
import { readContextFiles } from "../src/context-file-reader.js";
import { S } from "../src/strings.js";
import { agentInput, draft, fakeKeychain, ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-context-")); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

async function fixture(scope: "agents" | "projects") {
  const agents = new AgentFileStore(root, fakeKeychain(), root);
  const projects = new ProjectFileStore(root, (id) => agents.has(id));
  await agents.initialize(); await projects.initialize();
  const agent = await agents.save(draft());
  const project = await projects.create({ type: "other", name: "Plan" });
  const item = scope === "agents" ? agent : project;
  const store = scope === "agents" ? agents : projects;
  const jsonPath = join(root, scope, item.id, scope === "agents" ? "agent.json" : "project.json");
  const file = async (name: string, text = "Context") => { const path = join(root, name); await fs.writeFile(path, text); return path; };
  return { ...ipcFixture({ store: agents, projects }), agents, projects, store, item, jsonPath, file, scope };
}

describe.each(["agents", "projects"] as const)("%s context files", (scope) => {
  it("loads old JSON without the field as an empty list", async () => {
    const f = await fixture(scope);
    const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
    delete raw.contextFiles;
    await fs.writeFile(f.jsonPath, JSON.stringify(raw));
    expect((await f.store.list())[0].contextFiles).toEqual([]);
    if (scope === "agents") {
      await fs.unlink(f.jsonPath);
      expect((await f.store.list())[0].contextFiles).toEqual([]);
    }
  });

  it.each([
    null, "file", [null], [1], ["relative"], [""], ["/path\nfile"], ["/path\u0000file"], ["/path\u007ffile"],
    ["/same", "/same"], ["/" + "a".repeat(4096)], Array.from({ length: MAX_CONTEXT_FILES + 1 }, (_, i) => `/file-${i}`),
  ].map((contextFiles) => ({ contextFiles })))("rejects invalid stored list %#", async ({ contextFiles }) => {
    const f = await fixture(scope);
    const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
    await fs.writeFile(f.jsonPath, JSON.stringify({ ...raw, contextFiles }));
    expect(await f.store.list()).toEqual([]);
  });

  it("does not reset corrupt context metadata during an ordinary save", async () => {
    const f = await fixture(scope);
    const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
    const content = JSON.stringify({ ...raw, contextFiles: ["relative"] });
    await fs.writeFile(f.jsonPath, content);
    const value = { ...draft(), id: f.item.id, createdAt: f.item.createdAt, hasApiKey: false };
    const result = scope === "agents" ? await f.invoke("agents:save", value)
      : await f.invoke("projects:update", f.item.id, { type: "other", name: "Renamed" });
    expect(result).toEqual({ ok: false, code: "invalid" });
    expect(await fs.readFile(f.jsonPath, "utf8")).toBe(content);
  });

  it("ignores window paths on create and preserves the stored list on save", async () => {
    const f = await fixture(scope);
    const first = await f.file("first.md");
    const second = await f.file("second.md");
    const value = scope === "agents" ? draft("New") : { type: "other", name: "New" };
    expect(await f.invoke(`${scope}:${scope === "agents" ? "save" : "create"}`, { ...value, contextFiles: [second] }))
      .toMatchObject({ ok: true, value: { contextFiles: [] } });
    await f.store.addContextFiles(f.item.id, [first]);
    for (const contextFiles of [undefined, [], [second], "invalid"]) {
      const result = scope === "agents"
        ? await f.invoke("agents:save", { ...agentInput((await f.agents.list())[0]), contextFiles })
        : await f.invoke("projects:update", f.item.id, { type: "other", name: "Renamed", contextFiles });
      expect(result).toMatchObject({ ok: true, value: { contextFiles: [first] } });
    }
    expect(JSON.parse(await fs.readFile(f.jsonPath, "utf8")).contextFiles).toEqual([first]);
  });

  it("uses only picker paths, ignores cancel, deduplicates multi-picks, drops non-files and removes exact paths", async () => {
    const f = await fixture(scope);
    const first = await f.file("first.md"); const second = await f.file("second.md");
    const directory = join(root, "directory"); await fs.mkdir(directory);
    const before = await fs.readFile(f.jsonPath, "utf8");
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({ ok: true, value: { contextFiles: [] } });
    expect(await fs.readFile(f.jsonPath, "utf8")).toBe(before);
    expect(f.dialog.showOpenDialog).toHaveBeenCalledWith(f.window, { properties: ["openFile", "multiSelections"] });
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [first, first, directory, join(root, "missing"), "relative", second] });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({ ok: true, value: { contextFiles: [first, second] } });
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [second, first] });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({ ok: true, value: { contextFiles: [first, second] } });
    expect(await f.invoke(`${scope}:removeContextFile`, f.item.id, first + "-different")).toMatchObject({ ok: true, value: { contextFiles: [first, second] } });
    expect(await f.invoke(`${scope}:removeContextFile`, f.item.id, first)).toMatchObject({ ok: true, value: { contextFiles: [second] } });
    expect((await f.store.list())[0].contextFiles).toEqual([second]);
  });

  it("serializes edits with picker additions and enforces the combined count", async () => {
    const f = await fixture(scope);
    const paths = Array.from({ length: MAX_CONTEXT_FILES }, (_, i) => join(root, `file-${i}`));
    const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
    await fs.writeFile(f.jsonPath, JSON.stringify({ ...raw, contextFiles: paths }));
    const extra = await f.file("extra");
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [extra] });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toEqual({ ok: false, code: "invalid" });
    await Promise.all([f.store.removeContextFile(f.item.id, paths[0]), f.store.addContextFiles(f.item.id, [extra])]);
    expect((await f.store.list())[0].contextFiles).toEqual([...paths.slice(1), extra]);
  });

  it("preserves concurrent picker additions through ordinary edits", async () => {
    const f = await fixture(scope);
    const file = await f.file("context.md");
    const agent = agentInput((await f.agents.list())[0]);
    await Promise.all([
      f.store.addContextFiles(f.item.id, [file]),
      scope === "agents" ? f.agents.save(agent) : f.projects.update(f.item.id, { type: "other", name: "Changed" }),
    ]);
    expect((await f.store.list())[0].contextFiles).toEqual([file]);
  });

  it("validates new channel arguments before opening the picker or changing storage", async () => {
    const f = await fixture(scope);
    const path = join(root, "file");
    for (const args of [[], ["../bad"], [null], ["missing"], [f.item.id, [path]]]) {
      expect(await f.invoke(`${scope}:addContextFiles`, ...args)).toEqual({ ok: false, code: "invalid" });
    }
    for (const args of [[], [f.item.id], ["../bad", path], [f.item.id, "relative"], [f.item.id, path, "extra"], [f.item.id, null]]) {
      expect(await f.invoke(`${scope}:removeContextFile`, ...args)).toEqual({ ok: false, code: "invalid" });
    }
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
    expect((await f.store.list())[0].contextFiles).toEqual([]);
  });

  it.each(["unknown", "subframe", "missing", "destroyed"])("rejects %s senders on both channels", async (kind) => {
    const f = await fixture(scope);
    if (kind === "unknown") Object.assign(f.event, { sender: {} });
    if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
    if (kind === "missing") Object.assign(f.event, { senderFrame: null });
    if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toEqual({ ok: false, code: "invalid" });
    expect(await f.invoke(`${scope}:removeContextFile`, f.item.id, join(root, "file"))).toEqual({ ok: false, code: "invalid" });
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
  });
});

it("accepts the path-length and list-count boundaries and rejects sparse lists", () => {
  const paths = Array.from({ length: MAX_CONTEXT_FILES }, (_, i) => join(root, `file-${i}`));
  paths[0] = "/" + "x".repeat(4095);
  expect(validateContextFiles(paths)).toEqual(paths);
  expect(() => validateContextFiles(Array(1))).toThrow("invalid");
});

it("escapes path headers and checks exactly the first 8 KB for binary bytes", async () => {
  const first = join(root, 'a&"<b>.md');
  const second = join(root, "zero-after-prefix");
  await fs.writeFile(first, "Text");
  const content = Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0])]);
  await fs.writeFile(second, content);
  const result = await readContextFiles([first, second]);
  expect(result.notices).toEqual([]);
  expect(result.prefix).toBe(`<context_file path="${join(root, "a&amp;&quot;&lt;b&gt;.md")}">\nText\n</context_file>\n\n`
    + `<context_file path="${second}">\n${content.toString("utf8")}\n</context_file>\n\n`);
});

it("caps decoded UTF-8 content and still includes a later small file", async () => {
  const invalidUtf8 = join(root, "invalid-utf8"); const small = join(root, "small");
  await fs.writeFile(invalidUtf8, Buffer.alloc(Math.floor(MAX_CONTEXT_BYTES / 3) + 1, 255));
  await fs.writeFile(small, "Fits");
  expect(await readContextFiles([invalidUtf8, small])).toEqual({
    prefix: `<context_file path="${small}">\nFits\n</context_file>\n\n`, notices: [S.contextFiles.skippedLimit(invalidUtf8)],
  });
});

it("closes and skips a handle that is no longer a regular file after opening", async () => {
  const file = join(root, "changed"); await fs.writeFile(file, "Contents");
  const directoryInfo = await fs.stat(root);
  const handle = await fs.open(file, "r");
  vi.spyOn(handle, "stat").mockResolvedValue(directoryInfo);
  const read = vi.spyOn(handle, "read"); const close = vi.spyOn(handle, "close");
  vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
  expect(await readContextFiles([file])).toEqual({ prefix: "", notices: [S.contextFiles.skippedUnreadable(file)] });
  expect(read).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
});

it("returns regular file status and sizes without reading contents", async () => {
  const f = await fixture("agents");
  const file = await f.file("file.md", "é");
  const missing = join(root, "missing");
  const read = vi.spyOn(fs, "readFile");
  expect(await f.invoke("contextFiles:status", [file, missing, root])).toEqual({ ok: true, value: [
    { path: file, found: true, size: 2 }, { path: missing, found: false }, { path: root, found: false },
  ] });
  expect(read).not.toHaveBeenCalled();
  vi.spyOn(fs, "stat").mockRejectedValueOnce(Object.assign(new Error(), { code: "EACCES" }));
  expect(await f.invoke("contextFiles:status", [file])).toEqual({ ok: true, value: [{ path: file, found: false }] });
});

it("validates status arguments and rejects untrusted senders before stat", async () => {
  const f = await fixture("agents");
  const stat = vi.spyOn(fs, "stat");
  for (const args of [[], [[] , "extra"], [null], [["relative"]], [["/same", "/same"]], [["/x\n"]]]) {
    expect(await f.invoke("contextFiles:status", ...args)).toEqual({ ok: false, code: "invalid" });
  }
  Object.assign(f.event, { sender: {} });
  expect(await f.invoke("contextFiles:status", [join(root, "file")])).toEqual({ ok: false, code: "invalid" });
  expect(stat).not.toHaveBeenCalled();
});
