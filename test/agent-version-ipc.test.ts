import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { agentInput, draft, fakeKeychain, ipcFixture } from "./agent-fixtures.js";
import type { VersionList } from "../src/agents/agent-versions.js";

let root: string;
let store: AgentFileStore;
let keychain: ReturnType<typeof fakeKeychain>;
let f: ReturnType<typeof ipcFixture>;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-version-ipc-"));
  keychain = fakeKeychain();
  store = new AgentFileStore(root, keychain, root);
  await store.initialize();
  await store.save(draft(), "fixture-key");
  f = ipcFixture({ store });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const list = async () => (await store.versions("ada")).versions;

it("exposes summaries and full changes through IPC and restores without duplicating the current version", async () => {
  const first = (await list())[0];
  const agent = (await store.get("ada"))!;
  await store.save({ ...agentInput(agent), skills: ["debug"] });
  const result = await f.invoke<VersionList>("agents:versions", "ada");
  expect(result).toEqual({ ok: true, value: await store.versions("ada") });
  expect(await f.invoke("agents:version", "ada", (await list())[0].file)).toMatchObject({
    ok: true,
    value: { changes: [{ field: "skills", kind: "added" }] },
  });
  expect(await f.invoke("agents:restore", "ada", first.file)).toMatchObject({
    ok: true,
    value: { skills: [] },
  });
  const versions = await list();
  expect(versions).toHaveLength(3);
  expect((await store.version("ada", versions[0].file)).version).toMatchObject({
    reason: "restore",
    restoredFrom: first.savedAt,
  });
  await f.invoke("agents:restore", "ada", first.file);
  expect(await list()).toHaveLength(3);
});

it("preserves unversioned current settings first and keeps the key, memory, imported flag and other stores", async () => {
  const first = (await list())[0];
  const agent = (await store.get("ada"))!;
  await store.save(
    { ...agentInput(agent), identity: { ...agent.identity, role: "Imported role" } },
    undefined,
    { imported: true, contextFiles: [join(root, "pinned")] },
  );
  const identity = join(root, "agents", "ada", "identity.json");
  const changed = JSON.parse(await fs.readFile(identity, "utf8"));
  changed.role = "External current state";
  await fs.writeFile(identity, JSON.stringify(changed));
  await store.saveMemory("ada", "Current private memory");
  const independent = ["sessions", "schedules", "workflows"].map((name) => join(root, name));
  for (const directory of independent) {
    await fs.mkdir(directory);
    await fs.writeFile(join(directory, "fixture.json"), '{"keep":true}');
  }
  const memory = join(root, "agents", "ada", "memory.md");
  const mtime = (await fs.stat(memory)).mtimeMs;
  for (const method of Object.values(keychain)) method.mockClear();
  const restored = await f.invoke("agents:restore", "ada", first.file);
  expect(restored).toMatchObject({
    ok: true,
    value: { imported: true, hasApiKey: true, identity: agent.identity, contextFiles: [] },
  });
  const versions = await list();
  expect(versions).toHaveLength(4);
  expect((await store.version("ada", versions[1].file)).version).toMatchObject({
    reason: "save",
    agent: { identity: { role: "External current state" } },
  });
  expect(await fs.readFile(memory, "utf8")).toBe("Current private memory");
  expect((await fs.stat(memory)).mtimeMs).toBe(mtime);
  for (const directory of independent)
    expect(await fs.readFile(join(directory, "fixture.json"), "utf8")).toBe('{"keep":true}');
  for (const method of Object.values(keychain)) expect(method).not.toHaveBeenCalled();
  expect(await keychain.get("ada")).toBe("fixture-key");
  expect(
    JSON.parse(await fs.readFile(join(root, "agents", "ada", "agent.json"), "utf8")).imported,
  ).toBe(true);
});

it.each([
  "../identity.json",
  "../grace/versions/2026-01-01T00-00-00.000Z-abcd.json",
  "x/y",
  "x\\y",
  "/absolute",
  "",
  null,
  42,
  "2026-01-01T00-00-00.000Z-abcd.json\n",
  "2026-01-01T00:00:00.000Z-abcd.json",
  "2026-01-01T00-00-00.000Z-abcd.json/extra",
])("rejects an invalid version selector without reading or writing: %j", async (file) => {
  const read = vi.spyOn(fs, "readFile"),
    write = vi.spyOn(fs, "writeFile");
  for (const channel of ["agents:version", "agents:restore"])
    expect(await f.invoke(channel, "ada", file)).toEqual({ ok: false, code: "invalid" });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it.each(["../ada", "ada/../grace", "ada\\grace", "", null, 42, "missing"])(
  "rejects invalid and missing agent ids: %j",
  async (id) => {
    const file = (await list())[0].file;
    expect(await f.invoke("agents:versions", id)).toEqual({ ok: false, code: "invalid" });
    for (const channel of ["agents:version", "agents:restore"])
      expect(await f.invoke(channel, id, file)).toEqual({ ok: false, code: "invalid" });
  },
);

it("does not resolve a valid filename from a different agent", async () => {
  await store.save(draft("Grace"));
  const file = (await store.versions("grace")).versions[0].file;
  const write = vi.spyOn(fs, "writeFile");
  for (const channel of ["agents:version", "agents:restore"])
    expect(await f.invoke(channel, "ada", file)).toEqual({ ok: false, code: "invalid" });
  expect(write).not.toHaveBeenCalled();
});

it.each(["file", "folder"])("refuses history %s symlinks into another agent", async (kind) => {
  await store.save(draft("Grace"));
  const file = (await list())[0].file;
  const target = join(root, "agents", "grace", "versions");
  const folder = join(root, "agents", "ada", "versions");
  if (kind === "folder") {
    await fs.rm(folder, { recursive: true });
    await fs.symlink(target, folder, "dir");
  } else {
    await fs.rm(join(folder, file));
    await fs.symlink(
      join(target, (await store.versions("grace")).versions[0].file),
      join(folder, file),
    );
  }
  for (const channel of ["agents:version", "agents:restore"])
    expect(await f.invoke(channel, "ada", file)).toMatchObject({ ok: false });
  expect((await store.get("ada"))?.identity.name).toBe("Ada");
});

it.each(["unknown", "subframe", "missing", "destroyed"])("rejects %s IPC senders", async (kind) => {
  const file = (await list())[0].file;
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  const read = vi.spyOn(fs, "readFile");
  expect(await f.invoke("agents:versions", "ada")).toEqual({ ok: false, code: "invalid" });
  for (const channel of ["agents:version", "agents:restore"])
    expect(await f.invoke(channel, "ada", file)).toEqual({ ok: false, code: "invalid" });
  expect(read).not.toHaveBeenCalled();
});

it.each([
  ["versions", []],
  ["versions", ["ada", "extra"]],
  ["version", ["ada"]],
  ["version", ["ada", "file", "extra"]],
  ["restore", []],
  ["restore", ["ada"]],
  ["restore", ["ada", "file", "extra"]],
] as const)("checks argument counts for %s: %#", async (channel, args) => {
  expect(await f.invoke(`agents:${channel}`, ...args)).toEqual({ ok: false, code: "invalid" });
});

it("leaves current settings intact if preserving them fails before a restore", async () => {
  const file = (await list())[0].file;
  await fs.writeFile(join(root, "agents", "ada", "skills.json"), '["debug"]');
  vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("private path"));
  expect(await f.invoke("agents:restore", "ada", file)).toEqual({ ok: false, code: "storage" });
  expect((await store.get("ada"))?.skills).toEqual(["debug"]);
  expect(await list()).toHaveLength(1);
});
