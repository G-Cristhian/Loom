import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { MAX_CONTEXT_FILES, validateContextFiles } from "../src/context-files.js";
import { addRegularContextFiles } from "../src/context-file-reader.js";
import * as storageIpc from "../src/storage-ipc.js";
import { agentInput, draft, fakeKeychain, ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-context-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function fixture(scope: "agents" | "projects") {
  const agents = new AgentFileStore(root, fakeKeychain(), root);
  const projects = new ProjectFileStore(root, (id) => agents.has(id));
  await agents.initialize();
  await projects.initialize();
  const agent = await agents.save(draft());
  const project = await projects.create({ type: "other", name: "Plan" });
  const item = scope === "agents" ? agent : project;
  const store = scope === "agents" ? agents : projects;
  const jsonPath = join(root, scope, item.id, scope === "agents" ? "agent.json" : "project.json");
  const file = async (name: string, text = "Context") => {
    const path = join(root, name);
    await fs.writeFile(path, text);
    return path;
  };
  return {
    ...ipcFixture({ store: agents, projects }),
    agents,
    projects,
    store,
    item,
    jsonPath,
    file,
    scope,
  };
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
    { label: "non-array", value: "file", expected: [] },
    { label: "null", value: null, expected: [] },
    {
      label: "bad entries",
      value: ["/valid", "relative", null, 1, "/bad\nfile"],
      expected: ["/valid"],
    },
    {
      label: "duplicates",
      value: ["/first", "/first", "/second"],
      expected: ["/first", "/second"],
    },
    {
      label: "150 entries",
      value: Array.from({ length: 150 }, (_, i) => `/file-${i}`),
      expected: Array.from({ length: 100 }, (_, i) => `/file-${i}`),
    },
  ])(
    "keeps the item listed and open with $label in hand-edited context metadata",
    async ({ value, expected }) => {
      const f = await fixture(scope);
      const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
      await fs.writeFile(f.jsonPath, JSON.stringify({ ...raw, contextFiles: value }));
      expect(await f.store.list()).toMatchObject([{ id: f.item.id, contextFiles: expected }]);
      expect(await f.store.updateContextFiles(f.item.id, async (paths) => paths)).toMatchObject({
        id: f.item.id,
        contextFiles: expected,
      });
      const saved =
        scope === "agents"
          ? await f.agents.save(agentInput((await f.agents.list())[0]))
          : await f.projects.update(f.item.id, { type: "other", name: "Renamed" });
      expect(saved.contextFiles).toEqual(expected);
    },
  );

  it.each(
    [
      null,
      "file",
      [null],
      [1],
      ["relative"],
      [""],
      ["/path\nfile"],
      ["/path\u0000file"],
      ["/path\u007ffile"],
      ["/same", "/same"],
      ["/" + "a".repeat(4096)],
      Array.from({ length: MAX_CONTEXT_FILES + 1 }, (_, i) => `/file-${i}`),
    ].map((contextFiles) => ({ contextFiles })),
  )("strictly rejects an invalid write %# without changing the item", async ({ contextFiles }) => {
    const f = await fixture(scope);
    const before = await fs.readFile(f.jsonPath, "utf8");
    await expect(
      f.store.updateContextFiles(f.item.id, async () => contextFiles as string[]),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(await fs.readFile(f.jsonPath, "utf8")).toBe(before);
  });

  it("ignores window paths on create and preserves the stored list on save", async () => {
    const f = await fixture(scope);
    const first = await f.file("first.md");
    const second = await f.file("second.md");
    const value = scope === "agents" ? draft("New") : { type: "other", name: "New" };
    expect(
      await f.invoke(`${scope}:${scope === "agents" ? "save" : "create"}`, {
        ...value,
        contextFiles: [second],
      }),
    ).toMatchObject({ ok: true, value: { contextFiles: [] } });
    await f.store.updateContextFiles(f.item.id, (paths) => addRegularContextFiles(paths, [first]));
    for (const contextFiles of [undefined, [], [second], "invalid"]) {
      const result =
        scope === "agents"
          ? await f.invoke("agents:save", {
              ...agentInput((await f.agents.list())[0]),
              contextFiles,
            })
          : await f.invoke("projects:update", f.item.id, {
              type: "other",
              name: "Renamed",
              contextFiles,
            });
      expect(result).toMatchObject({ ok: true, value: { contextFiles: [first] } });
    }
    expect(JSON.parse(await fs.readFile(f.jsonPath, "utf8")).contextFiles).toEqual([first]);
  });

  it("uses only picker paths, ignores cancel, deduplicates multi-picks, drops non-files and removes exact paths", async () => {
    const f = await fixture(scope);
    const first = await f.file("first.md");
    const second = await f.file("second.md");
    const directory = join(root, "directory");
    await fs.mkdir(directory);
    const before = await fs.readFile(f.jsonPath, "utf8");
    const write = vi.spyOn(fs, "writeFile");
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({
      ok: true,
      value: { contextFiles: [] },
    });
    expect(await fs.readFile(f.jsonPath, "utf8")).toBe(before);
    expect(write).not.toHaveBeenCalled();
    expect(f.dialog.showOpenDialog).toHaveBeenCalledWith(f.window, {
      properties: ["openFile", "multiSelections"],
    });
    f.dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: [first, first, directory, join(root, "missing"), "relative", second],
    });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({
      ok: true,
      value: { contextFiles: [first, second] },
    });
    write.mockClear();
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [second, first] });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toMatchObject({
      ok: true,
      value: { contextFiles: [first, second] },
    });
    expect(
      await f.invoke(`${scope}:removeContextFile`, f.item.id, first + "-different"),
    ).toMatchObject({ ok: true, value: { contextFiles: [first, second] } });
    expect(write).not.toHaveBeenCalled();
    expect(await f.invoke(`${scope}:removeContextFile`, f.item.id, first)).toMatchObject({
      ok: true,
      value: { contextFiles: [second] },
    });
    expect((await f.store.list())[0].contextFiles).toEqual([second]);
  });

  it("serializes edits with picker additions and enforces the combined count", async () => {
    const f = await fixture(scope);
    const paths = Array.from({ length: MAX_CONTEXT_FILES }, (_, i) => join(root, `file-${i}`));
    const raw = JSON.parse(await fs.readFile(f.jsonPath, "utf8"));
    await fs.writeFile(f.jsonPath, JSON.stringify({ ...raw, contextFiles: paths }));
    const extra = await f.file("extra");
    f.dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [extra] });
    expect(await f.invoke(`${scope}:addContextFiles`, f.item.id)).toEqual({
      ok: false,
      code: "invalid",
    });
    await Promise.all([
      f.store.updateContextFiles(f.item.id, async (current) =>
        current.filter((path) => path !== paths[0]),
      ),
      f.store.updateContextFiles(f.item.id, (paths) => addRegularContextFiles(paths, [extra])),
    ]);
    expect((await f.store.list())[0].contextFiles).toEqual([...paths.slice(1), extra]);
  });

  it("preserves concurrent picker additions through ordinary edits", async () => {
    const f = await fixture(scope);
    const file = await f.file("context.md");
    const agent = agentInput((await f.agents.list())[0]);
    await Promise.all([
      f.store.updateContextFiles(f.item.id, (paths) => addRegularContextFiles(paths, [file])),
      scope === "agents"
        ? f.agents.save(agent)
        : f.projects.update(f.item.id, { type: "other", name: "Changed" }),
    ]);
    expect((await f.store.list())[0].contextFiles).toEqual([file]);
  });

  it("validates new channel arguments before opening the picker or changing storage", async () => {
    const f = await fixture(scope);
    const path = join(root, "file");
    for (const args of [[], ["../bad"], [null], ["missing"], [f.item.id, [path]]]) {
      expect(await f.invoke(`${scope}:addContextFiles`, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    for (const args of [
      [],
      [f.item.id],
      ["../bad", path],
      [f.item.id, "relative"],
      [f.item.id, path, "extra"],
      [f.item.id, null],
    ]) {
      expect(await f.invoke(`${scope}:removeContextFile`, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    expect(f.dialog.showOpenDialog).not.toHaveBeenCalled();
    expect((await f.store.list())[0].contextFiles).toEqual([]);
  });
});

it("accepts the path-length and list-count boundaries and rejects sparse lists", () => {
  const paths = Array.from({ length: MAX_CONTEXT_FILES }, (_, i) => join(root, `file-${i}`));
  paths[0] = "/" + "x".repeat(4095);
  expect(validateContextFiles(paths)).toEqual(paths);
  expect(validateContextFiles(undefined)).toEqual([]);
  expect(() => validateContextFiles(Array(1))).toThrow("invalid");
});

it.each(["{bad json", "null", "[]"])(
  "keeps an agent listed and open with unparseable or corrupt agent.json: %s",
  async (raw) => {
    const f = await fixture("agents");
    await fs.writeFile(f.jsonPath, raw);
    expect(await f.agents.list()).toMatchObject([{ id: f.item.id, contextFiles: [] }]);
    expect(await f.agents.has(f.item.id)).toBe(true);
    expect(await f.agents.updateContextFiles(f.item.id, async (paths) => paths)).toMatchObject({
      contextFiles: [],
    });
  },
);

it("keeps an agent listed and open when agent.json is a directory", async () => {
  const f = await fixture("agents");
  await fs.unlink(f.jsonPath);
  await fs.mkdir(f.jsonPath);
  expect(await f.agents.list()).toMatchObject([{ id: f.item.id, contextFiles: [] }]);
  expect(await f.agents.has(f.item.id)).toBe(true);
  expect(await f.agents.updateContextFiles(f.item.id, async (paths) => paths)).toMatchObject({
    contextFiles: [],
  });
});

it.each(["agents", "projects"] as const)(
  "stats only the pinned %s paths selected by scope and id",
  async (scope) => {
    const f = await fixture(scope);
    const file = await f.file("file.md", "é");
    const missing = join(root, "missing");
    const denied = join(root, "denied");
    const unc = String.raw`\\server\share\file`;
    await f.store.updateContextFiles(f.item.id, async () => [file, missing, root, denied, unc]);
    const stat = fs.stat.bind(fs);
    const stats = vi.spyOn(fs, "stat").mockImplementation((...args) => {
      if (args[0] === denied) return Promise.reject(Object.assign(new Error(), { code: "EACCES" }));
      return stat(...args);
    });
    const read = vi.spyOn(fs, "readFile");
    const requestScope = scope === "agents" ? "agent" : "project";
    expect(await f.invoke("contextFiles:status", requestScope, f.item.id)).toEqual({
      ok: true,
      value: [
        { path: file, state: "ok", size: 2, modifiedAt: (await stat(file)).mtime.toISOString() },
        { path: missing, state: "missing" },
        { path: root, state: "unreadable" },
        { path: denied, state: "unreadable" },
        { path: unc, state: "unreadable" },
      ],
    });
    expect(stats.mock.calls.map(([path]) => path)).toEqual([file, missing, root, denied]);
    expect(
      read.mock.calls.some(([path]) => [file, missing, root, denied, unc].includes(String(path))),
    ).toBe(false);
  },
);

it("rejects arbitrary status paths, invalid scopes and ids before stat", async () => {
  const f = await fixture("agents");
  const stat = vi.spyOn(fs, "stat");
  for (const args of [
    [],
    [[join(root, "file")]],
    ["agent", [join(root, "file")]],
    ["agents", f.item.id],
    ["agent", "../bad"],
    ["project", "missing"],
    ["agent", f.item.id, "extra"],
    [null, f.item.id],
  ]) {
    expect(await f.invoke("contextFiles:status", ...args)).toEqual({ ok: false, code: "invalid" });
  }
  expect(stat).not.toHaveBeenCalled();
});

it("registers all context file channels through storageHandler", async () => {
  const original = storageIpc.storageHandler;
  const channels: string[] = [];
  vi.spyOn(storageIpc, "storageHandler").mockImplementation((...args) => {
    const handle = original(...args);
    return (...args) => {
      channels.push(args[0]);
      handle(...args);
    };
  });
  await fixture("agents");
  expect(channels.filter((channel) => /ContextFile|contextFiles/.test(channel))).toEqual([
    "agents:addContextFiles",
    "agents:removeContextFile",
    "projects:addContextFiles",
    "projects:removeContextFile",
    "contextFiles:status",
  ]);
});
