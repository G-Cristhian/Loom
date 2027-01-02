import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KeychainError } from "../src/keychain.js";
import { AgentFileStore } from "../src/agent-files.js";
import { createAgentDraft, type Agent } from "../src/agents/agent.js";
import { harnessToConfig } from "../src/agents/harness-config.js";
import {
  agentInput,
  deferred,
  draft,
  fakeKeychain,
  files,
  ipcFixture,
  readJson,
  savedAgent,
  identity,
} from "./agent-fixtures.js";
import { claudeFixture, fakeToken, tokenAccount } from "./cli-fixtures.js";

let root: string;
let store: AgentFileStore;
let keychain: ReturnType<typeof fakeKeychain>;
const path = (id: string, file = "") => join(root, "agents", id, file);

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-store-"));
  keychain = fakeKeychain();
  store = new AgentFileStore(root, keychain);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

it("checks library membership and rejects invalid ids without reading files", async () => {
  const agent = await store.save(draft());
  const read = vi.spyOn(fs, "readFile");
  for (const id of [
    undefined,
    null,
    42,
    {},
    "",
    "../ada",
    "Ada",
    "ada ",
    "a".repeat(65),
    "a".repeat(64) + "-word",
  ]) {
    await expect(store.has(id)).resolves.toBe(false);
  }
  expect(read).not.toHaveBeenCalled();
  await expect(store.has("missing")).resolves.toBe(false);
  await expect(store.has(agent.id)).resolves.toBe(true);
  await fs.rm(path(agent.id, "backend.json"));
  expect((await store.list()).map((saved) => saved.id)).toEqual([agent.id]);
  await expect(store.has(agent.id)).resolves.toBe(true);
});

it("returns the newest of the configuration file mtimes without writing display metadata", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T12:00:00.000Z"));
  const agent = await store.save(draft());
  expect(agent.updatedAt).toBe("2026-12-11T12:00:00.000Z");
  expect(agent.folder).toBe(path(agent.id));
  for (const [index, file] of files.entries()) {
    const date = new Date(Date.UTC(2025, 0, index + 1));
    await fs.utimes(path(agent.id, file), date, date);
  }
  const expected = { ...agent, updatedAt: "2025-01-07T00:00:00.000Z" };
  expect(await store.list()).toEqual([expected]);
  const write = vi.spyOn(fs, "writeFile");
  expect(await store.save(agentInput(agent))).toEqual(expected);
  expect(write).not.toHaveBeenCalled();
  for (const file of files) {
    const content = await fs.readFile(path(agent.id, file), "utf8");
    expect(content).not.toContain("updatedAt");
    expect(content).not.toContain("folder");
    expect(content).not.toContain(root);
  }
  const changed = await store.save({ ...agentInput(agent), skills: ["debug"] });
  expect(changed.updatedAt).toBe("2026-12-11T12:00:00.000Z");
});

it.each([
  { updatedAt: "2025-01-01" },
  { folder: "ignored" },
  { updatedAt: { invalid: true }, folder: ["ignored"] },
])("rejects display metadata sent back in create and update payloads: %j", async (metadata) => {
  const agent = await store.save(draft());
  const write = vi.spyOn(fs, "writeFile");
  await expect(store.save({ ...draft("New"), ...metadata }, "new-key")).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.save({ ...agentInput(agent), ...metadata }, "new-key")).rejects.toMatchObject({
    code: "invalid",
  });
  expect(write).not.toHaveBeenCalled();
  expect(keychain.set).not.toHaveBeenCalled();
});

it("ignores extra files, directory times, staging files and links when computing metadata", async () => {
  const agent = await store.save(draft());
  const date = new Date("2025-01-06T00:00:00.000Z");
  for (const file of files) await fs.utimes(path(agent.id, file), date, date);
  await fs.mkdir(path(agent.id, "memory/notes"));
  const note = path(agent.id, "memory/notes/context.md");
  await fs.writeFile(note, "Project context.");
  const later = new Date("2041-01-01T00:00:00.000Z");
  await fs.utimes(note, later, later);
  const staging = path(agent.id, ".tmp-interrupted");
  await fs.writeFile(staging, "Temporary content.");
  await fs.utimes(staging, later, later);
  await fs.utimes(path(agent.id, "memory"), later, later);
  await fs.symlink(path(agent.id), path(agent.id, "loop"), "dir");
  expect((await store.list())[0].updatedAt).toBe("2025-01-06T00:00:00.000Z");
  expect((await store.save(agentInput(agent))).updatedAt).toBe("2025-01-06T00:00:00.000Z");
});

it("lists an agent even when an extra memory subfolder cannot be read", async () => {
  const agent = await store.save(draft());
  const extra = path(agent.id, "memory/unreadable");
  await fs.mkdir(extra);
  const readdir = fs.readdir;
  const read = vi.spyOn(fs, "readdir").mockImplementation(async (...args) => {
    if (String(args[0]) === extra) throw Object.assign(new Error("Unreadable"), { code: "EACCES" });
    return readdir(...args);
  });
  expect(await store.list()).toMatchObject([agentInput(agent)]);
  expect(read.mock.calls.some(([folder]) => String(folder) === extra)).toBe(false);
});

it("returns the saved agent and retains the replacement key when metadata reading throws", async () => {
  const agent = await store.save(draft(), "old-key");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T12:00:00.000Z"));
  let identityStats = 0;
  const lstat = fs.lstat;
  let metadataFailed = false;
  vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
    if (String(args[0]) === path(agent.id, "identity.json") && ++identityStats === 3) {
      metadataFailed = true;
      throw new Error("Metadata unavailable");
    }
    return lstat(...args);
  });
  const write = vi.spyOn(fs, "writeFile");
  expect(await store.save(agentInput(agent), "new-key")).toEqual({
    ...agent,
    updatedAt: "2026-12-11T12:00:00.000Z",
  });
  expect(metadataFailed).toBe(true);
  expect(write).not.toHaveBeenCalled();
  expect(await keychain.get(agent.id)).toBe("new-key");
  expect(keychain.delete).not.toHaveBeenCalled();
  expect(keychain.set).toHaveBeenCalledTimes(2);
  expect(await readJson(root, agent.id, "backend.json")).toEqual({
    ...agent.backend,
    apiKey: "keychain",
  });
});

it("keeps a readable agent visible when its timestamp cannot be formatted", async () => {
  const agent = await store.save(draft());
  const lstat = fs.lstat;
  vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
    const info = await lstat(...args);
    if (String(args[0]) === path(agent.id, "identity.json")) info.mtimeMs = NaN;
    return info;
  });
  expect(await store.list()).toEqual([{ ...agent, updatedAt: agent.createdAt }]);
});

it("abbreviates only a complete home-directory prefix using a temporary home", async () => {
  const home = join(root, "home");
  const userData = join(home, ".config", "Loom");
  const atHome = new AgentFileStore(userData, keychain, home);
  await atHome.initialize();
  const saved = await atHome.save(draft());
  expect(saved.folder).toBe("~" + join(userData, "agents", saved.id).slice(home.length));
  expect(await atHome.list()).toMatchObject([agentInput(saved)]);
  const neighbor = new AgentFileStore(join(root, "home-other"), keychain, home);
  await neighbor.initialize();
  const outside = await neighbor.save(draft());
  expect(outside.folder).toBe(join(root, "home-other", "agents", outside.id));
});

it("keeps paths and metadata out of failed IPC results", async () => {
  const agent = await store.save(draft());
  const { invoke } = ipcFixture({ store });
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error(path(agent.id, "identity.json")));
  const result = await invoke("agents:save", {
    ...agentInput(agent),
    identity: { ...agent.identity, name: "Renamed" },
  });
  expect(result).toEqual({ ok: false, code: "storage" });
  expect(JSON.stringify(result)).not.toContain(root);
  expect(result).not.toHaveProperty("updatedAt");
  expect(result).not.toHaveProperty("folder");
});

it("returns an empty library when agents are missing and initializes only its own directory idempotently", async () => {
  await store.initialize();
  expect(await fs.readdir(root)).toEqual(["agents"]);
  await fs.rm(join(root, "agents"), { recursive: true });
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(root)).toEqual([]);
});

it("creates every human-readable file and reads the same settings on startup", async () => {
  const input = draft();
  input.skills = ["testing", "debug", "review"];
  input.harness = {
    does: "Build.\n## Other\n",
    always: "Test.",
    never: "Guess.",
    communicates: "Clearly.\n",
  };
  input.memory.categories.domain = true;
  input.memory.seed = "A course project.";
  input.tools.github = { enabled: true, permission: "write" };
  input.tools.terminal = { permission: "allowed", allowedCommands: "npm test\nnpm run build" };
  const agent = await store.save(input);
  expect(agent.id).toBe("ada");
  expect(Number.isFinite(Date.parse(agent.createdAt))).toBe(true);
  expect(await fs.readdir(path(agent.id), { recursive: true })).toEqual(
    expect.arrayContaining([...files, "memory"]),
  );
  expect(await readJson(root, agent.id, "identity.json")).toEqual({
    ...input.identity,
    createdAt: agent.createdAt,
  });
  expect(await readJson(root, agent.id, "backend.json")).toEqual({
    ...input.backend,
    apiKey: null,
  });
  expect(await fs.readFile(path(agent.id, "harness.md"), "utf8")).toBe(
    harnessToConfig(input.harness),
  );
  expect(await readJson(root, agent.id, "skills.json")).toEqual(input.skills);
  expect(await readJson(root, agent.id, "tools.json")).toEqual(input.tools);
  expect(await readJson(root, agent.id, "memory/config.json")).toEqual(input.memory);
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const contents = await fs.readFile(path(agent.id, file), "utf8");
    expect(contents).toBe(JSON.stringify(JSON.parse(contents), null, 2) + "\n");
  }
  expect(await new AgentFileStore(root, keychain).list()).toMatchObject([agentInput(agent)]);
  const listed = await store.list();
  listed[0].identity.name = "Only changed in memory";
  expect((await store.list())[0].identity.name).toBe("Ada");
});

it.each(["{broken", "null", "[]"])(
  "recovers corrupt files without changing or removing anything: %s",
  async (raw) => {
    const agent = await store.save(draft());
    await fs.writeFile(path(agent.id, "tools.json"), raw);
    await fs.rm(path(agent.id, "backend.json"));
    await fs.writeFile(path(agent.id, "harness.md"), "Incomplete instructions");
    await fs.mkdir(path("nameless"));
    await fs.writeFile(path("nameless", "identity.json"), '{"role":"No name"}');
    await fs.mkdir(path(".tmp-interrupted"));
    await fs.writeFile(path(".tmp-interrupted", "identity.json"), '{"name":"Hidden"}');
    const date = new Date("2025-01-01T00:00:00.000Z");
    for (const file of files.filter((file) => file !== "backend.json"))
      await fs.utimes(path(agent.id, file), date, date);
    const write = vi.spyOn(fs, "writeFile");
    const remove = vi.spyOn(fs, "rm");
    expect(await store.list()).toEqual([
      {
        ...agent,
        tools: { ...agent.tools, terminal: { permission: "none", allowedCommands: "" } },
        updatedAt: "2025-01-01T00:00:00.000Z",
      },
    ]);
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(await fs.readFile(path(agent.id, "tools.json"), "utf8")).toBe(raw);
    expect(await fs.readdir(join(root, "agents"))).toEqual([".tmp-interrupted", "ada", "nameless"]);
  },
);

it("recovers fields independently with the existing recovery rules", async () => {
  const valid = await store.save(draft());
  const partial = await store.save(draft("Recovered"));
  await fs.writeFile(
    path(partial.id, "identity.json"),
    '{"name":"Recovered","role":null,"color":"unknown"}',
  );
  await fs.writeFile(path(partial.id, "backend.json"), '{"id":"codex","model":"retired"}');
  await fs.writeFile(path(partial.id, "skills.json"), '["debug","missing","debug","testing"]');
  await fs.writeFile(
    path(partial.id, "memory/config.json"),
    '{"categories":{"domain":true,"history":"yes"}}',
  );
  await fs.writeFile(
    path(partial.id, "tools.json"),
    JSON.stringify({
      github: { enabled: true, permission: "full" },
      canvas: { enabled: true, permission: "read" },
      files: { enabled: "yes", directory: 123 },
      web: null,
      terminal: { enabled: false, permission: "full", allowedCommands: "npm test" },
    }),
  );
  const date = new Date("2025-01-01T00:00:00.000Z");
  for (const file of files) await fs.utimes(path(partial.id, file), date, date);
  const recovered = (await store.list())[0];
  expect(recovered).toEqual({
    ...createAgentDraft(),
    contextFiles: [],
    folder: path(partial.id),
    updatedAt: "2025-01-01T00:00:00.000Z",
    id: partial.id,
    createdAt: new Date(0).toISOString(),
    hasApiKey: false,
    identity: identity({ name: "Recovered", role: "", color: "blue" }),
    backend: { id: "codex", model: "retired", authMethod: "cli" },
    skills: ["debug", "testing"],
    memory: {
      ...createAgentDraft().memory,
      categories: { ...createAgentDraft().memory.categories, domain: true },
    },
    tools: {
      ...createAgentDraft().tools,
      github: { enabled: true, permission: "read" },
      canvas: { enabled: true },
      terminal: { permission: "none", allowedCommands: "npm test" },
    },
  });
  expect((await store.list())[1]).toMatchObject(agentInput(valid));
  await store.save(draft("New"));
  expect((await store.list())[0]).toEqual(recovered);
});

it("sorts by creation time and uses folder names as ids even if identity files have duplicate ids", async () => {
  const first = await store.save(draft("Zulu"));
  const second = await store.save(draft("Alpha"));
  await fs.writeFile(
    path(first.id, "identity.json"),
    JSON.stringify({ ...first.identity, id: "duplicate", createdAt: "2026-01-01" }),
  );
  await fs.writeFile(
    path(second.id, "identity.json"),
    JSON.stringify({ ...second.identity, id: "duplicate", createdAt: "2026-02-01" }),
  );
  expect((await store.list()).map((agent) => agent.id)).toEqual(["zulu", "alpha"]);
});

it("updates only changed files via temp-file renames and keeps the folder and creation date", async () => {
  const agent = await store.save(draft());
  const timestamps = await Promise.all(
    files.map(async (file) => (await fs.stat(path(agent.id, file))).mtimeMs),
  );
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  expect(await store.save(agentInput(agent))).toMatchObject(agentInput(agent));
  expect(write).not.toHaveBeenCalled();
  const updated = {
    ...agentInput(agent),
    identity: { ...agent.identity, name: "New name" },
    createdAt: "2020-01-01",
  };
  const result = await store.save(updated);
  expect(result).toEqual({
    ...updated,
    contextFiles: agent.contextFiles,
    createdAt: agent.createdAt,
    updatedAt: expect.any(String),
    folder: path(agent.id),
  });
  expect(write).toHaveBeenCalledTimes(2);
  expect(rename).toHaveBeenNthCalledWith(
    1,
    expect.stringContaining(".tmp-"),
    path(agent.id, "identity.json"),
  );
  expect(rename.mock.calls[1][1]).toContain(path(agent.id, "versions/"));
  expect(await fs.readdir(join(root, "agents"))).toEqual([agent.id]);
  for (const [index, file] of files.entries()) {
    if (file !== "identity.json")
      expect((await fs.stat(path(agent.id, file))).mtimeMs).toBe(timestamps[index]);
  }
});

it.each([
  ["  Ada  Lovelace!! -- ", "ada-lovelace"],
  ["A/B.C_1", "abc1"],
  ["---", "agent"],
  ["你好 ✨", "agent"],
])("derives the slug for %s", async (name, slug) => {
  expect((await store.save(draft(name))).id).toBe(slug);
});

it("serializes concurrent creates and allocates -2 and -3 even when occupied folders are nameless", async () => {
  await fs.mkdir(path("ada"));
  const agents = await Promise.all([store.save(draft()), store.save(draft()), store.save(draft())]);
  expect(agents.map((agent) => agent.id)).toEqual(["ada-2", "ada-3", "ada-4"]);
});

it.each([
  "..",
  "../outside",
  "a/b",
  "/tmp/outside",
  "C:\\outside",
  "a\\b",
  "",
  "-ada",
  "ada--2",
  "ada\n",
  "ada\r",
])("rejects unsafe ids before saving or deleting: %s", async (id) => {
  const saved = await store.save(draft());
  await expect(store.save({ ...agentInput(saved), id })).rejects.toMatchObject({ code: "invalid" });
  await expect(store.delete(id)).rejects.toMatchObject({ code: "invalid" });
  expect(await store.list()).toMatchObject([agentInput(saved)]);
});

it("rejects invalid drafts and unknown update ids without writing", async () => {
  await expect(store.save(draft(" "))).rejects.toMatchObject({ code: "invalid" });
  await expect(store.save(agentInput(savedAgent({ id: "missing" })))).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(
    store.save({ ...draft(), backend: { ...draft().backend, model: "missing" } }),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(join(root, "agents"))).toEqual([]);
});

it("rejects retired model ids on save without writing", async () => {
  const agent = await store.save(draft());
  const before = await store.list();
  const write = vi.spyOn(fs, "writeFile");
  const backend = { ...agent.backend, model: "claude-opus-4" };
  await expect(store.save({ ...draft("New"), backend })).rejects.toMatchObject({ code: "invalid" });
  await expect(store.save({ ...agentInput(agent), backend })).rejects.toMatchObject({
    code: "invalid",
  });
  expect(write).not.toHaveBeenCalled();
  expect(await store.list()).toEqual(before);
});

it("stores keys only in the keychain, preserves them without a new key, and returns only hasApiKey", async () => {
  const secret = "private-api-key-for-test";
  const agent = await store.save(draft(), secret);
  expect(keychain.set).toHaveBeenCalledWith(agent.id, secret);
  expect(await readJson(root, agent.id, "backend.json")).toEqual({
    ...agent.backend,
    apiKey: "keychain",
  });
  expect(agent.hasApiKey).toBe(true);
  const updated = await store.save(
    { ...agentInput(agent), hasApiKey: false, skills: ["debug"] },
    "",
  );
  expect(updated.hasApiKey).toBe(true);
  expect(keychain.set).toHaveBeenCalledTimes(1);
  expect(keychain.get).not.toHaveBeenCalled();
  expect(JSON.stringify(await store.list())).not.toContain(secret);
  for (const file of files)
    expect(await fs.readFile(path(agent.id, file), "utf8")).not.toContain(secret);
  await store.save(agentInput(updated), "replacement-key");
  expect(await keychain.get(agent.id)).toBe("replacement-key");
});

it("fails before writing when the keychain rejects a key but permits a save without one", async () => {
  const saved = await store.save(draft());
  const write = vi.spyOn(fs, "writeFile");
  keychain.set.mockRejectedValue(new KeychainError());
  await expect(store.save(draft("New"), "secret")).rejects.toMatchObject({
    code: "keychain",
    message: "keychain",
  });
  await expect(
    store.save({ ...agentInput(saved), skills: ["debug"] }, "secret"),
  ).rejects.toMatchObject({ code: "keychain" });
  expect(write).not.toHaveBeenCalled();
  expect(keychain.available).not.toHaveBeenCalled();
  expect(await fs.readdir(join(root, "agents"))).toEqual([saved.id]);
  expect(await store.list()).toMatchObject([agentInput(saved)]);
  await store.save(draft("No key"));
  expect(await store.list()).toHaveLength(2);
});

it("deletes the folder before removing its keychain entry, tolerating keychain cleanup failures", async () => {
  const saved = await store.save(draft(), "secret");
  await store.delete(saved.id);
  expect(await fs.readdir(join(root, "agents"))).toEqual([]);
  expect(keychain.delete).toHaveBeenCalledWith(saved.id);
  expect(await keychain.get(saved.id)).toBeUndefined();
  const other = await store.save(draft(), "another-key");
  keychain.delete.mockImplementation(() => {
    throw new Error("Unavailable");
  });
  await expect(store.delete(other.id)).resolves.toBeUndefined();
  expect(await store.list()).toEqual([]);
});

it("cleans up failed creates, rolls back the new key, and lets the queue continue", async () => {
  const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await expect(store.save(draft(), "secret")).rejects.toThrow("private path");
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(join(root, "agents"))).toEqual([]);
  expect(await keychain.get("ada")).toBeUndefined();
  rename.mockRestore();
  expect((await store.save(draft())).id).toBe("ada");
});

it("does not truncate an existing file when an atomic update fails", async () => {
  const saved = await store.save(draft());
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await expect(
    store.save({ ...agentInput(saved), identity: { ...saved.identity, name: "Changed" } }),
  ).rejects.toThrow("private path");
  expect(await store.list()).toMatchObject([agentInput(saved)]);
  expect(await fs.readdir(path(saved.id))).not.toEqual(
    expect.arrayContaining([expect.stringContaining(".tmp-")]),
  );
});

it("does not overwrite existing data after a read failure", async () => {
  const saved = await store.save(draft());
  const read = vi
    .spyOn(fs, "readFile")
    .mockRejectedValueOnce(Object.assign(new Error("private path"), { code: "EACCES" }));
  await expect(store.save(agentInput(saved))).rejects.toThrow("private path");
  read.mockRestore();
  expect(await store.list()).toMatchObject([agentInput(saved)]);
});

it("skips folder links and refuses writes through a linked memory directory", async () => {
  const saved = await store.save(draft());
  await fs.symlink(path(saved.id), path("linked"), "dir");
  expect(await store.list()).toMatchObject([agentInput(saved)]);
  await expect(store.delete("linked")).rejects.toMatchObject({ code: "storage" });
  await fs.rm(path(saved.id, "memory"), { recursive: true });
  await fs.mkdir(join(root, "projects"));
  await fs.symlink(join(root, "projects"), path(saved.id, "memory"), "dir");
  await expect(store.save(agentInput(saved))).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it("hides a complete staging folder until its final rename", async () => {
  const ready = deferred();
  const paused = deferred();
  const rename = fs.rename;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (to === path("ada")) {
      ready.resolve();
      await paused.promise;
    }
    await rename(from, to);
  });
  const saving = store.save(draft());
  try {
    await ready.promise;
    const folders = await fs.readdir(join(root, "agents"));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatch(/^\.tmp-/);
    expect(await new AgentFileStore(root, keychain).list()).toEqual([]);
  } finally {
    paused.resolve();
  }
  expect(await store.list()).toMatchObject([agentInput(await saving)]);
});

it.each([
  [
    "backend.json",
    (agent: Agent) => {
      agent.backend = { id: "codex", model: "gpt-6-astra", authMethod: "cli" };
    },
  ],
  [
    "harness.md",
    (agent: Agent) => {
      agent.harness.does = "Updated instructions.";
    },
  ],
  [
    "skills.json",
    (agent: Agent) => {
      agent.skills = ["debug", "testing"];
    },
  ],
  [
    "tools.json",
    (agent: Agent) => {
      agent.tools.web.enabled = true;
    },
  ],
  [
    "memory/config.json",
    (agent: Agent) => {
      agent.memory.seed = "Updated context.";
    },
  ],
] as const)("updates only %s when its content changes", async (file, change) => {
  const saved = await store.save(draft());
  change(saved);
  const rename = vi.spyOn(fs, "rename");
  const write = vi.spyOn(fs, "writeFile");
  const result = await store.save(agentInput(saved));
  expect(result).toEqual({ ...saved, updatedAt: expect.any(String) });
  expect(rename).toHaveBeenCalledTimes(2);
  expect(rename).toHaveBeenNthCalledWith(1, expect.stringContaining(".tmp-"), path(saved.id, file));
  expect(rename.mock.calls[1][1]).toContain(path(saved.id, "versions/"));
  expect(write).toHaveBeenCalledTimes(2);
  expect(await store.list()).toMatchObject([agentInput(result)]);
});

it("does not publish a new key reference if another updated file cannot be written", async () => {
  const saved = await store.save(draft());
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await expect(store.save({ ...agentInput(saved), skills: ["debug"] }, "secret")).rejects.toThrow(
    "private path",
  );
  expect((await store.list())[0].hasApiKey).toBe(false);
  expect(await readJson(root, saved.id, "backend.json")).toEqual({
    ...saved.backend,
    apiKey: null,
  });
  expect(await keychain.get(saved.id)).toBeUndefined();
});

it("restores the previous key if a replacement save fails", async () => {
  const saved = await store.save(draft(), "original-key");
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await expect(store.save({ ...agentInput(saved), skills: ["debug"] }, "new-key")).rejects.toThrow(
    "private path",
  );
  expect(await store.list()).toMatchObject([agentInput(saved)]);
  expect(await keychain.get(saved.id)).toBe("original-key");
});

it("keeps the folder and key when the deletion rename fails", async () => {
  const saved = await store.save(draft(), "secret");
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private path"));
  await expect(store.delete(saved.id)).rejects.toThrow("private path");
  expect(keychain.delete).not.toHaveBeenCalled();
  expect(await store.list()).toMatchObject([agentInput(saved)]);
});

it("caps long slugs before allocating collision suffixes and trims a trailing hyphen", async () => {
  const name = "a".repeat(300);
  const first = await store.save(draft(name));
  const second = await store.save(draft(name));
  expect(first.id).toBe("a".repeat(64));
  expect(second.id).toBe("a".repeat(64) + "-2");
  expect((await store.save(draft("b".repeat(63) + " " + "c".repeat(236)))).id).toBe("b".repeat(63));
  expect((await store.list()).map((agent) => agent.identity.name)).toContain(name);
});

it("reads folders in parallel and skips an unreadable folder beside two good ones", async () => {
  const ada = await store.save(draft());
  const bad = await store.save(draft("Bad"));
  const grace = await store.save(draft("Grace"));
  const paused = deferred();
  const started = new Set<string>();
  const read = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation(async (...args) => {
    const file = String(args[0]);
    if (file === path(bad.id, "identity.json"))
      throw Object.assign(new Error("Unreadable"), { code: "EACCES" });
    if ([path(ada.id, "identity.json"), path(grace.id, "identity.json")].includes(file)) {
      started.add(file);
      await paused.promise;
    }
    return read(...args);
  });
  const listing = store.list();
  try {
    await vi.waitFor(() => expect(started.size).toBe(2));
  } finally {
    paused.resolve();
  }
  expect(await listing).toMatchObject([agentInput(ada), agentInput(grace)]);
});

it("hides a deleted agent even when removal fails and cleans leftover folders at startup", async () => {
  const saved = await store.save(draft(), "secret");
  const kept = await store.save(draft("Kept"));
  const remove = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("private path"));
  const { invoke } = ipcFixture({ store });
  expect(await invoke("agents:delete", saved.id)).toEqual({ ok: true, value: undefined });
  expect(await store.list()).toMatchObject([agentInput(kept)]);
  expect(keychain.delete).toHaveBeenCalledExactlyOnceWith(saved.id);
  expect(await keychain.get(saved.id)).toBeUndefined();
  const entries = await fs.readdir(join(root, "agents"));
  expect(entries).toEqual([expect.stringMatching(/^\.tmp-/), kept.id]);
  remove.mockRestore();
  await new AgentFileStore(root, keychain).initialize();
  expect(await fs.readdir(join(root, "agents"))).toEqual([kept.id]);
  expect(await store.list()).toMatchObject([agentInput(kept)]);
});

it("renames the folder before waiting for keychain cleanup and tolerates cleanup failure", async () => {
  const saved = await store.save(draft(), "secret");
  const entered = deferred();
  const cleanup = deferred();
  keychain.delete.mockImplementationOnce(async () => {
    entered.resolve();
    await cleanup.promise;
    throw new KeychainError();
  });
  const deleting = store.delete(saved.id);
  try {
    await entered.promise;
    expect(await new AgentFileStore(root, keychain).list()).toEqual([]);
    expect(await fs.readdir(join(root, "agents"))).toEqual([expect.stringMatching(/^\.tmp-/)]);
  } finally {
    cleanup.resolve();
  }
  await deleting;
  expect(await fs.readdir(join(root, "agents"))).toEqual([]);
});

it("does not contact the keychain when deleting agents without a key reference or a missing id", async () => {
  const saved = await store.save(draft());
  await store.delete(saved.id);
  await store.delete(saved.id);
  expect(keychain.delete).not.toHaveBeenCalled();
  expect(keychain.available).not.toHaveBeenCalled();
});

it("leaves every original file intact and removes staged files when a later temp write fails", async () => {
  const saved = await store.save(draft(), "original-key");
  const originals = await Promise.all(
    files.map((file) => fs.readFile(path(saved.id, file), "utf8")),
  );
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile")
    .mockImplementationOnce(write)
    .mockRejectedValueOnce(new Error("Disk full"));
  const rename = vi.spyOn(fs, "rename");
  const changed = {
    ...agentInput(saved),
    identity: { ...saved.identity, name: "New name" },
    skills: ["debug"] as Agent["skills"],
  };
  const { invoke } = ipcFixture({ store });
  expect(await invoke("agents:save", changed, "new-key")).toEqual({ ok: false, code: "storage" });
  expect(rename).not.toHaveBeenCalled();
  expect(await Promise.all(files.map((file) => fs.readFile(path(saved.id, file), "utf8")))).toEqual(
    originals,
  );
  expect(await fs.readdir(root, { recursive: true })).not.toEqual(
    expect.arrayContaining([expect.stringContaining(".tmp-")]),
  );
  expect(await keychain.get(saved.id)).toBe("original-key");
  expect(await store.list()).toMatchObject([agentInput(saved)]);
});

it("stages every changed file before publishing any of them and publishes backend last", async () => {
  const saved = await store.save(draft());
  const changed = {
    ...agentInput(saved),
    identity: { ...saved.identity, name: "New name" },
    memory: { ...saved.memory, seed: "New context" },
  };
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  const updated = await store.save(changed, "secret");
  expect(write).toHaveBeenCalledTimes(4);
  expect(rename).toHaveBeenCalledTimes(4);
  expect(Math.max(...write.mock.invocationCallOrder.slice(0, 3))).toBeLessThan(
    Math.min(...rename.mock.invocationCallOrder.slice(0, 3)),
  );
  expect(rename.mock.calls[2][1]).toBe(path(saved.id, "backend.json"));
  expect(write.mock.invocationCallOrder[3]).toBeGreaterThan(rename.mock.invocationCallOrder[2]);
  expect(rename.mock.calls[3][1]).toContain(path(saved.id, "versions/"));
  expect(await store.list()).toMatchObject([agentInput(updated)]);
});

it("reads each current file once on update and leaves unchanged files unwritten", async () => {
  const saved = await store.save(draft());
  const read = vi.spyOn(fs, "readFile");
  const write = vi.spyOn(fs, "writeFile");
  const rename = vi.spyOn(fs, "rename");
  await store.save(agentInput(saved));
  expect(read.mock.calls.map(([file]) => String(file)).sort()).toEqual(
    files.map((file) => path(saved.id, file)).sort(),
  );
  expect(write).not.toHaveBeenCalled();
  expect(rename).not.toHaveBeenCalled();
});

it.each([
  null,
  {},
  { ...draft(), identity: { name: " " } },
  { ...draft(), skills: ["unknown"] },
  { ...draft(), skills: new Array(3) },
  { ...draft(), skills: ["debug", "debug"] },
  { ...draft(), backend: { ...draft().backend, apiKey: "must-not-be-written" } },
  { ...draft(), tools: { ...draft().tools, files: { enabled: true, directory: " " } } },
  { ...draft(), memory: { categories: {}, seed: "" } },
  { ...draft(), harness: { ...draft().harness, does: 42 } },
])("rejects malformed input at the store boundary: %j", async (value) => {
  await expect(store.save(value)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(join(root, "agents"))).toEqual([]);
  expect(keychain.set).not.toHaveBeenCalled();
});

it.each([null, 5, { key: "secret" }, "key\n", "key\u009f"])(
  "rejects malformed API keys before touching storage: %j",
  async (apiKey) => {
    await expect(store.save(draft(), apiKey)).rejects.toMatchObject({ code: "invalid" });
    expect(await fs.readdir(join(root, "agents"))).toEqual([]);
    expect(keychain.set).not.toHaveBeenCalled();
  },
);

it("refuses reads and writes through linked files without changing the link target", async () => {
  const saved = await store.save(draft());
  const outside = join(root, "projects", "identity.json");
  const original = await fs.readFile(path(saved.id, "identity.json"), "utf8");
  await fs.mkdir(join(root, "projects"));
  await fs.writeFile(outside, original);
  await fs.rm(path(saved.id, "identity.json"));
  await fs.symlink(outside, path(saved.id, "identity.json"));
  expect(await store.list()).toEqual([]);
  await expect(store.save(agentInput(saved))).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readFile(outside, "utf8")).toBe(original);
  await store.delete(saved.id);
  expect(await fs.readFile(outside, "utf8")).toBe(original);
});

it("writes CLI auth for Claude and preserves an existing API key without accessing the keychain", async () => {
  const agent = await store.save(draft(), "fixture-existing-key");
  expect(agent.backend.authMethod).toBe("cli");
  keychain.get.mockClear();
  keychain.set.mockClear();
  const saved = await store.save({
    ...agentInput(agent),
    identity: { ...agent.identity, role: "Updated" },
  });
  expect(await readJson(root, saved.id, "backend.json")).toEqual({
    id: "claude",
    model: agent.backend.model,
    authMethod: "cli",
    apiKey: "keychain",
  });
  expect(saved.hasApiKey).toBe(true);
  expect(keychain.get).not.toHaveBeenCalled();
  expect(keychain.set).not.toHaveBeenCalled();
  expect(keychain.delete).not.toHaveBeenCalled();
  expect(await keychain.get(saved.id)).toBe("fixture-existing-key");
});

it("saving an agent named Claude OAuth Token does not touch the Claude connection token", async () => {
  const f = claudeFixture();
  const agents = new AgentFileStore(root, f.keychain, f.home);
  await f.cli.saveToken(fakeToken);
  f.keychain.set.mockClear();
  const agent = await agents.save(draft("Claude OAuth Token"), "fixture-agent-api-key");
  expect(agent.id).toBe("claude-oauth-token");
  expect(f.keychain.set).toHaveBeenCalledExactlyOnceWith(agent.id, "fixture-agent-api-key");
  expect(f.keychain.delete).not.toHaveBeenCalled();
  expect(await f.keychain.get(agent.id)).toBe("fixture-agent-api-key");
  expect(await f.keychain.get(tokenAccount)).toBe(fakeToken);
  expect(await f.cli.env()).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: fakeToken });
});

it.each([undefined, "apiKey", null, 1, "cli"])(
  "loads Claude authMethod %j as cli",
  async (authMethod) => {
    const agent = await store.save(draft());
    await fs.writeFile(
      join(root, "agents", agent.id, "backend.json"),
      JSON.stringify({ id: "claude", model: agent.backend.model, authMethod, apiKey: null }),
    );
    expect((await store.list())[0].backend).toEqual({
      id: "claude",
      model: agent.backend.model,
      authMethod: "cli",
    });
  },
);

it.each(["gpt"] as const)("never loads or saves authMethod for %s", async (id) => {
  const model = "gpt-4.1";
  const agent = await store.save({ ...draft(), backend: { id, model } });
  expect(await readJson(root, agent.id, "backend.json")).toEqual({ id, model, apiKey: null });
  await fs.writeFile(
    join(root, "agents", agent.id, "backend.json"),
    JSON.stringify({ id, model, authMethod: "cli", apiKey: null }),
  );
  const loaded = (await store.list())[0];
  expect(loaded.backend).toEqual({ id, model });
  await store.save(agentInput(loaded));
  expect(await readJson(root, agent.id, "backend.json")).toEqual({ id, model, apiKey: null });
  await expect(
    store.save({ ...draft(), backend: { id, model, authMethod: "cli" } }),
  ).rejects.toMatchObject({ code: "invalid" });
});

it.each([undefined, "apiKey", null, 1, "cli"])(
  "loads old Codex authMethod %j as cli",
  async (authMethod) => {
    const agent = await store.save(draft());
    const model = "gpt-6-astra";
    await fs.writeFile(
      path(agent.id, "backend.json"),
      JSON.stringify({ id: "codex", model, authMethod, apiKey: null }),
    );
    const loaded = (await store.list())[0];
    expect(loaded.backend).toEqual({ id: "codex", model, authMethod: "cli" });
    await store.save(agentInput(loaded));
    expect(await readJson(root, agent.id, "backend.json")).toEqual({
      id: "codex",
      model,
      authMethod: "cli",
      apiKey: null,
    });
  },
);

it("saves Codex CLI auth and preserves an old Codex key without accessing the keychain", async () => {
  const backend = { id: "codex", model: "gpt-6-astra", authMethod: "cli" } as const;
  const agent = await store.save({ ...draft(), backend }, "fixture-existing-key");
  expect(agent.backend).toEqual(backend);
  expect(await readJson(root, agent.id, "backend.json")).toEqual({
    ...backend,
    apiKey: "keychain",
  });
  await fs.writeFile(
    path(agent.id, "backend.json"),
    JSON.stringify({ id: backend.id, model: backend.model, apiKey: "keychain" }),
  );
  for (const method of Object.values(keychain)) method.mockClear();
  const loaded = (await store.list())[0];
  const saved = await store.save({
    ...agentInput(loaded),
    identity: { ...loaded.identity, role: "Updated" },
  });
  expect(saved.backend).toEqual(backend);
  expect(saved.hasApiKey).toBe(true);
  expect(await readJson(root, saved.id, "backend.json")).toEqual({
    ...backend,
    apiKey: "keychain",
  });
  for (const method of Object.values(keychain)) expect(method).not.toHaveBeenCalled();
  expect(await keychain.get(saved.id)).toBe("fixture-existing-key");
});

it.each([
  ["claude", "claude-sonnet-4", "claude-sonnet-5-5"],
  ["claude", "claude-opus-4", "claude-opus-5-5"],
  ["codex", "gpt-5-codex", "gpt-6-astra"],
  ["codex", "gpt-5.1-codex", "gpt-6-astra"],
  ["gemini", "gemini-2.5-pro", "gemini-3.8-flash"],
  ["gemini", "gemini-2.5-flash", "gemini-3.5-flash-lite"],
  ["claude", "claude-sonnet-5-5", "claude-sonnet-5-5"],
  ["claude", "claude-opus-5-5", "claude-opus-5-5"],
  ["codex", "gpt-6.2-sol", "gpt-6-astra"],
  ["codex", "gpt-6.3-astra", "gpt-6-astra"],
  ["codex", "gpt-5.3-codex", "gpt-6-astra"],
  ["gemini", "gemini-3.8-flash", "gemini-3.8-flash"],
  ["gemini", "gemini-3.5-flash-lite", "gemini-3.5-flash-lite"],
  ["gpt", "gpt-4.1", "gpt-4.1"],
  ["gpt", "gpt-4.1-mini", "gpt-4.1-mini"],
  ["claude", 1, "claude-sonnet-5-5"],
  ["claude", null, "claude-sonnet-5-5"],
  [undefined, "claude-opus-4", "claude-opus-5-5"],
  [undefined, "gpt-5-codex", "claude-sonnet-5-5"],
  ["unknown-backend", "claude-opus-4", "claude-opus-5-5"],
  ["claude", "unknown-model", "claude-sonnet-5-5"],
  ["codex", "unknown-model", "unknown-model"],
  ["gemini", "unknown-model", "gemini-3.8-flash"],
  ["gpt", "unknown-model", "gpt-4.1"],
  ["codex", "claude-opus-4", "claude-opus-4"],
  ["claude", "gemini-2.5-flash", "claude-sonnet-5-5"],
  ["gemini", "gpt-5.1-codex", "gemini-3.8-flash"],
  ["gpt", "claude-opus-4", "gpt-4.1"],
  ["claude", "toString", "claude-sonnet-5-5"],
  ["codex", "__proto__", "__proto__"],
] as const)(
  "recovers %s model %s as %s without writing until a normal save",
  async (id, model, expected) => {
    const agent = await store.save(draft());
    const backendPath = path(agent.id, "backend.json");
    await fs.writeFile(backendPath, JSON.stringify({ id, model, apiKey: null }));
    const oldDate = new Date("2025-01-01T00:00:00.000Z");
    for (const file of files) await fs.utimes(path(agent.id, file), oldDate, oldDate);
    const snapshot = async () =>
      Promise.all(
        files.map(async (file) => ({
          file,
          content: await fs.readFile(path(agent.id, file), "utf8"),
          mtime: (await fs.stat(path(agent.id, file))).mtimeMs,
        })),
      );
    const before = await snapshot();
    const write = vi.spyOn(fs, "writeFile");
    const rename = vi.spyOn(fs, "rename");
    const loaded = (await store.get(agent.id))!;
    const expectedId =
      id === undefined || id === "unknown-backend" ? createAgentDraft().backend.id : id;
    expect(loaded.backend).toEqual({
      id: expectedId,
      model: expected,
      ...(expectedId === "gpt" ? {} : { authMethod: "cli" }),
    });
    expect(await store.list()).toEqual([loaded]);
    expect(await store.has(agent.id)).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
    await store.save(agentInput(loaded));
    expect(await readJson(root, agent.id, "backend.json")).toEqual({
      ...loaded.backend,
      apiKey: null,
    });
  },
);

it("persists a rejected Codex model notice once and allows a different rejected model", async () => {
  const input = draft();
  input.backend = { id: "codex", model: "unknown-model", authMethod: "cli" };
  const agent = await store.save(input);
  expect(await store.claimCodexModelNotice(agent.id, "unknown-model")).toBe(true);
  expect(await store.claimCodexModelNotice(agent.id, "unknown-model")).toBe(false);
  await store.save(agentInput(agent));
  const reloaded = new AgentFileStore(root, keychain);
  expect(await reloaded.claimCodexModelNotice(agent.id, "unknown-model")).toBe(false);
  const saved = (await reloaded.get(agent.id))!;
  await reloaded.save({
    ...agentInput(saved),
    backend: { ...saved.backend, model: "another-model" },
  });
  expect(await reloaded.claimCodexModelNotice(agent.id, "another-model")).toBe(true);
});
