import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { validVersionFile } from "../src/agent-version-files.js";
import { agentDraft } from "../src/agents/agent.js";
import { S } from "../src/strings.js";
import { agentInput, deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import { transferFile, transferStores } from "./agent-transfer-fixtures.js";
import { importAgents } from "../src/agent-transfer-import.js";

let root: string;
let store: AgentFileStore;
let keychain: ReturnType<typeof fakeKeychain>;
const folder = (id = "ada") => join(root, "agents", id, "versions");
const entries = async () => (await store.versions("ada")).versions;
const snapshots = async () =>
  Promise.all((await entries()).map((entry) => store.version("ada", entry.file)));
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-versions-"));
  keychain = fakeKeychain();
  store = new AgentFileStore(root, keychain, join(root, "fake-home"));
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

it("writes a private atomic version after settings, with only draft settings and pinned paths", async () => {
  const rename = vi.spyOn(fs, "rename");
  const agent = await store.save(draft(), "fixture-api-secret");
  const [entry] = await entries();
  expect(validVersionFile(entry.file)).toBe(true);
  expect(entry).toMatchObject({ reason: "save", summary: S.agents.versions.first });
  const path = join(folder(), entry.file);
  expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
  expect(rename.mock.calls.at(-1)).toEqual([
    expect.stringContaining(join("versions", ".tmp-")),
    path,
  ]);
  expect(await fs.readdir(folder())).toEqual([entry.file]);
  expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual({
    version: 1,
    savedAt: entry.savedAt,
    reason: "save",
    agent: agentDraft(agent),
    contextFiles: [],
  });
  await store.saveMemory(agent.id, "fixture-private-memory-file");
  await store.save({ ...agentInput(agent), skills: ["testing"] });
  for (const file of await fs.readdir(folder())) {
    expect(await fs.readFile(join(folder(), file), "utf8")).not.toMatch(
      /fixture-api-secret|hasApiKey|fixture-private-memory-file|sessions|imported/,
    );
  }
  expect((await store.readMemory(agent.id)).text).toBe("fixture-private-memory-file");
});

it("does not version a no-op, reordered properties, API key replacement or memory file edits", async () => {
  const agent = await store.save(draft(), "first-key");
  const before = await entries();
  const input = agentInput(agent);
  input.identity = Object.fromEntries(
    Object.entries(input.identity).reverse(),
  ) as typeof input.identity;
  await store.save(input);
  await store.save(input, "second-key");
  await store.saveMemory(agent.id, "Notes");
  expect(await entries()).toEqual(before);
  expect(await keychain.get(agent.id)).toBe("second-key");
});

it("preserves the previous settings on the first edit of an agent without history", async () => {
  const agent = await store.save(draft());
  await fs.rm(folder(), { recursive: true });
  expect(await store.versions(agent.id)).toEqual({ versions: [], skipped: 0 });
  await store.save(agentInput(agent));
  expect(await entries()).toEqual([]);
  await store.save({ ...agentInput(agent), skills: ["debug"] });
  const versions = await snapshots();
  expect(versions).toHaveLength(2);
  expect(versions[0]).toMatchObject({
    version: { reason: "save", agent: { skills: ["debug"] } },
    changes: [{ field: "skills", kind: "added" }],
  });
  expect(versions[1]).toMatchObject({
    version: { reason: "before", agent: agentDraft(agent) },
    changes: [],
  });
  expect((await entries())[1].summary).toBe(S.agents.versions.beforeHistory);
  expect(await store.restore(agent.id, versions[1].file)).toMatchObject({ skills: [] });
});

it("records import Replace through the normal save path", async () => {
  const stores = await transferStores(root);
  const agent = await stores.agents.save(draft());
  const { file } = transferFile();
  file.agents[0].agent.harness.does = "Imported instructions";
  const result = await importAgents(JSON.stringify(file), { a1: "replace", a2: "skip" }, stores);
  expect(result.errors).toEqual([]);
  expect(await entries()).toHaveLength(2);
  expect((await snapshots())[0]).toMatchObject({
    version: { reason: "import", agent: { harness: { does: "Imported instructions" } } },
  });
  expect(await stores.agents.get(agent.id)).toMatchObject({ imported: true });
});

it("records pinned path changes and restores them without reading the files", async () => {
  const agent = await store.save(draft());
  const first = (await entries())[0];
  const paths = [join(root, "absent-context")];
  await store.updateContextFiles(agent.id, async () => paths);
  await store.updateContextFiles(agent.id, async () => paths);
  expect(await entries()).toHaveLength(2);
  expect((await snapshots())[0].changes).toMatchObject([
    { field: "pinnedFiles", kind: "added", after: paths[0] },
  ]);
  expect(await store.restore(agent.id, first.file)).toMatchObject({ contextFiles: [] });
  expect(await entries()).toHaveLength(3);
});

it("prunes the oldest past 50 with ordered timestamps under a fixed and backwards clock", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  let agent = await store.save(draft());
  const first = (await entries())[0];
  for (let i = 1; i <= 51; i++) {
    if (i === 30) vi.setSystemTime(new Date("2025-01-01T00:00:00.000Z"));
    agent = await store.save({
      ...agentInput(agent),
      identity: { ...agent.identity, role: `Role ${i}` },
    });
  }
  const list = await entries();
  expect(list).toHaveLength(50);
  expect(await fs.readdir(folder())).toHaveLength(50);
  expect(list.map((entry) => entry.savedAt)).toEqual(
    [...list.map((entry) => entry.savedAt)].sort().reverse(),
  );
  expect(new Set(list.map((entry) => entry.savedAt)).size).toBe(50);
  await expect(fs.stat(join(folder(), first.file))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await store.version("ada", list[49].file)).version.agent.identity.role).toBe("Role 2");
  expect(list[49].summary).toBe(S.agents.versions.oldestKept);
  expect((await store.version("ada", list[49].file)).comparison).toBe("unavailable");
}, 15_000);

it("deletes versions with the agent", async () => {
  const agent = await store.save(draft());
  await store.delete(agent.id);
  await expect(fs.stat(folder())).rejects.toMatchObject({ code: "ENOENT" });
});

it("skips and counts malformed, unreadable, linked and non-file entries, comparing readable neighbors", async () => {
  let agent = await store.save(draft());
  agent = await store.save({ ...agentInput(agent), skills: ["debug"] });
  const unreadable = (await entries())[0].file;
  await store.save({ ...agentInput(agent), skills: ["testing"] });
  await fs.writeFile(join(folder(), "broken.json"), "{}");
  const malformed = "2020-01-01T00-00-00.000Z-aaaa.json";
  await fs.writeFile(join(folder(), malformed), "{bad json");
  await fs.mkdir(join(folder(), "2020-01-01T00-00-00.001Z-aaaa.json"));
  await fs.symlink(
    join(folder(), unreadable),
    join(folder(), "2020-01-01T00-00-00.002Z-aaaa.json"),
  );
  await fs.writeFile(join(folder(), ".tmp-interrupted"), "temporary");
  const read = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation(async (...args) => {
    if (String(args[0]) === join(folder(), unreadable)) throw new Error("Unreadable");
    return read(...args);
  });
  const list = await store.versions(agent.id);
  expect(list.skipped).toBe(4);
  expect(list.versions).toHaveLength(2);
  const latest = await store.version(agent.id, list.versions[0].file);
  expect(latest.changes).toMatchObject([
    { field: "skills", kind: "added", after: S.skills.names.testing },
  ]);
  expect(latest.changes).toHaveLength(1);
});

it.each([
  { version: 2 },
  { savedAt: "not a date" },
  { savedAt: "2020-01-01T00:00:00.000Z" },
  { reason: "other" },
  { restoredFrom: "2020-01-01T00:00:00.000Z" },
  { contextFiles: ["relative"] },
  { contextFiles: null },
  { hasApiKey: true },
  { agent: { ...draft(), id: "ada" } },
])("skips invalid snapshot shapes: %j", async (patch) => {
  await store.save(draft());
  const [entry] = await entries();
  const path = join(folder(), entry.file);
  const original = JSON.parse(await fs.readFile(path, "utf8"));
  await fs.writeFile(path, JSON.stringify({ ...original, ...patch }));
  expect(await store.versions("ada")).toEqual({ versions: [], skipped: 1 });
});

it("the agent loader never visits the versions folder", async () => {
  const agent = await store.save(draft());
  const read = fs.readdir;
  const spy = vi.spyOn(fs, "readdir").mockImplementation(async (...args) => {
    if (String(args[0]) === folder()) throw new Error("History inaccessible");
    return read(...args);
  });
  expect(await store.get(agent.id)).toMatchObject(agentInput(agent));
  expect(await store.list()).toMatchObject([agentInput(agent)]);
  expect(await store.has(agent.id)).toBe(true);
  expect(spy.mock.calls.some(([path]) => path === folder())).toBe(false);
});

it("holds the agent queue until the version is committed", async () => {
  const entered = deferred(),
    release = deferred();
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).includes("/versions/")) {
      entered.resolve();
      await release.promise;
    }
    return rename(from, to);
  });
  const saving = store.save(draft());
  await entered.promise;
  let listed = false;
  const listing = store.versions("ada").then((result) => {
    listed = true;
    return result;
  });
  try {
    await Promise.resolve();
    expect(listed).toBe(false);
  } finally {
    release.resolve();
  }
  await saving;
  expect((await listing).versions).toHaveLength(1);
});

it("succeeds with committed settings and key when history fails, without adding a version", async () => {
  const agent = await store.save(draft(), "old-key");
  const rename = fs.rename;
  const before = await entries();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).includes("/versions/")) throw new Error("History disk failure");
    return rename(from, to);
  });
  await expect(
    store.save({ ...agentInput(agent), skills: ["debug"] }, "new-key"),
  ).resolves.toMatchObject({ skills: ["debug"], hasApiKey: true });
  expect(await entries()).toEqual(before);
  expect(warn).toHaveBeenCalledWith(S.agents.versions.recordError);
  expect(await keychain.get(agent.id)).toBe("new-key");
  expect(await store.get(agent.id)).toMatchObject({ skills: ["debug"], hasApiKey: true });
  expect((await fs.readdir(folder())).some((file) => file.startsWith(".tmp-"))).toBe(false);
});

it("succeeds with committed context paths when history fails, without adding a version", async () => {
  const agent = await store.save(draft());
  const before = await entries();
  const rename = fs.rename;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).includes("/versions/")) throw new Error("History disk failure");
    return rename(from, to);
  });
  const contextFiles = [join(root, "pinned")];
  await expect(store.updateContextFiles(agent.id, async () => contextFiles)).resolves.toMatchObject(
    { contextFiles },
  );
  expect(await store.get(agent.id)).toMatchObject({ contextFiles });
  expect(await entries()).toEqual(before);
  expect(warn).toHaveBeenCalledWith(S.agents.versions.recordError);
  expect((await fs.readdir(folder())).some((file) => file.startsWith(".tmp-"))).toBe(false);
});

it("loads retired models and restores their replacement through strict save validation", async () => {
  const agent = await store.save(draft());
  const [first] = await entries();
  const path = join(folder(), first.file);
  const old = JSON.parse(await fs.readFile(path, "utf8"));
  old.agent.backend.model = "claude-sonnet-4";
  await fs.writeFile(path, JSON.stringify(old));
  expect((await store.versions(agent.id)).skipped).toBe(0);
  expect((await store.version(agent.id, first.file)).version.agent.backend.model).toBe(
    "claude-sonnet-5-5",
  );
  await expect(store.save(old.agent)).rejects.toMatchObject({ code: "invalid" });
  await store.save({ ...agentInput(agent), skills: ["debug"] });
  expect(await store.restore(agent.id, first.file)).toMatchObject({
    backend: { model: "claude-sonnet-5-5" },
    skills: [],
  });
  expect((await snapshots())[0].version.agent.backend.model).toBe("claude-sonnet-5-5");
});

it("loads versions missing a newer field using the agent loader defaults", async () => {
  const agent = await store.save(draft());
  const [first] = await entries();
  const path = join(folder(), first.file);
  const old = JSON.parse(await fs.readFile(path, "utf8"));
  delete old.agent.tools.web;
  await fs.writeFile(path, JSON.stringify(old));
  expect((await store.versions(agent.id)).skipped).toBe(0);
  expect((await store.version(agent.id, first.file)).version.agent.tools.web).toEqual({
    enabled: false,
  });
  await expect(store.save(old.agent)).rejects.toMatchObject({ code: "invalid" });
});

it("still rejects a recovered version that fails normal save validation before restoring", async () => {
  const agent = await store.save(draft());
  const [first] = await entries();
  const path = join(folder(), first.file);
  const old = JSON.parse(await fs.readFile(path, "utf8"));
  old.agent.tools.files = { enabled: true, directory: "" };
  await fs.writeFile(path, JSON.stringify(old));
  expect((await store.versions(agent.id)).skipped).toBe(0);
  await expect(store.restore(agent.id, first.file)).rejects.toMatchObject({ code: "invalid" });
  expect(await store.get(agent.id)).toMatchObject(agentInput(agent));
  expect(await entries()).toHaveLength(1);
});

it("sweeps interrupted version temp files on startup without touching versions or following links", async () => {
  await store.save(draft());
  await store.save(draft("Grace"));
  const before = await entries();
  const outside = join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, ".tmp-keep"), "keep");
  await fs.writeFile(join(folder(), ".tmp-interrupted"), "partial version");
  await fs.rm(folder("grace"), { recursive: true });
  await fs.symlink(outside, folder("grace"), "dir");
  await store.initialize();
  expect(await fs.readdir(folder())).toEqual(before.map((entry) => entry.file));
  expect(await fs.readFile(join(outside, ".tmp-keep"), "utf8")).toBe("keep");
});

it("does not block startup when a version temp sweep fails", async () => {
  await store.save(draft());
  await fs.writeFile(join(folder(), ".tmp-interrupted"), "partial version");
  vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("Cleanup unavailable"));
  await expect(store.initialize()).resolves.toBeUndefined();
  expect(await entries()).toHaveLength(1);
});

it("ignores stray files without counting them as unreadable versions", async () => {
  await store.save(draft());
  const before = await store.versions("ada");
  for (const file of ["notes.txt", "broken.json", ".tmp-interrupted", "2020-01-01.json"]) {
    await fs.writeFile(join(folder(), file), "not a version");
  }
  expect(await store.versions("ada")).toEqual(before);
});

it("does not call a readable version the first when an earlier version cannot be read", async () => {
  const agent = await store.save(draft());
  const [first] = await entries();
  await store.save({ ...agentInput(agent), skills: ["debug"] });
  await fs.writeFile(join(folder(), first.file), "invalid json");
  const [oldest] = await entries();
  expect(oldest.summary).toBe(S.agents.versions.oldestKept);
  expect((await store.version("ada", oldest.file)).comparison).toBe("unavailable");
});

it("does not rewrite settings or history for an identical restore after recovery reorders fields", async () => {
  const agent = await store.save(draft());
  const [entry] = await entries();
  const path = join(root, "agents", agent.id, "memory", "config.json");
  const date = new Date("2020-01-01T00:00:00.000Z");
  await fs.utimes(path, date, date);
  const original = await fs.readFile(path, "utf8");
  const before = await fs.stat(path);
  const current = await store.get(agent.id);
  const rename = vi.spyOn(fs, "rename");
  expect(await store.restore(agent.id, entry.file)).toEqual(current);
  expect(rename).not.toHaveBeenCalled();
  expect(await fs.readFile(path, "utf8")).toBe(original);
  expect((await fs.stat(path)).mtimeMs).toBe(before.mtimeMs);
  expect(await entries()).toEqual([entry]);
});
