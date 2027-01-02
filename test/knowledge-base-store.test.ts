import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { buildExport, parseImport } from "../src/agents/agent-transfer.js";
import { importAgents } from "../src/agent-transfer-import.js";
import { versionChanges, versionState, versionSummary } from "../src/agents/agent-versions.js";
import { S } from "../src/strings.js";
import { agentInput, draft, fakeKeychain, readJson } from "./agent-fixtures.js";
import { transferStores } from "./agent-transfer-fixtures.js";

let root: string, store: AgentFileStore;
const metadata = () => readJson(root, "ada", "agent.json");
const versions = async () => (await store.versions("ada")).versions;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-kb-store-"));
  store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("sets, changes and clears only the optional folder and records each change as a save", async () => {
  for (const folder of [join(root, "docs"), join(root, "books"), null]) {
    const count = (await versions()).length;
    const saved = await store.setKnowledgeBase("ada", folder);
    const expected = folder ? { folder } : undefined;
    expect(saved.knowledgeBase).toEqual(expected);
    expect((await store.get("ada"))?.knowledgeBase).toEqual(expected);
    expect((await metadata()).knowledgeBase).toEqual(expected);
    expect(Object.keys(await metadata())).toEqual(
      folder ? ["contextFiles", "knowledgeBase"] : ["contextFiles"],
    );
    const entries = await versions();
    expect(entries).toHaveLength(count + 1);
    expect(entries[0].reason).toBe("save");
    expect(entries[0].summary).toContain(S.agents.versions.fields.knowledgeBase);
    expect((await store.version("ada", entries[0].file)).version.knowledgeBase).toEqual(expected);
  }
});

it("does not write, change timestamps or create a version for unchanged values", async () => {
  for (const folder of [null, join(root, "docs")]) {
    await store.setKnowledgeBase("ada", folder);
    const saved = await store.get("ada");
    const history = await versions();
    const path = join(root, "agents", "ada", "agent.json");
    const before = await fs.stat(path);
    const write = vi.spyOn(fs, "writeFile"),
      rename = vi.spyOn(fs, "rename");
    expect(await store.setKnowledgeBase("ada", folder)).toEqual(saved);
    expect(write).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect((await fs.stat(path)).mtimeMs).toBe(before.mtimeMs);
    expect(await versions()).toEqual(history);
    vi.restoreAllMocks();
  }
});

it("preserves the folder through queued settings and pinned-file writes and ignores renderer-supplied paths", async () => {
  const original = (await store.get("ada"))!;
  const folder = join(root, "docs");
  const newAgent = await store.save({ ...draft("New"), knowledgeBase: { folder } });
  expect(newAgent).not.toHaveProperty("knowledgeBase");
  await Promise.all([
    store.setKnowledgeBase("ada", folder),
    store.save({
      ...agentInput(original),
      identity: { ...original.identity, role: "Edited" },
      knowledgeBase: { folder: join(root, "forged") },
    }),
    store.updateContextFiles("ada", async () => [join(root, "pinned.md")]),
  ]);
  expect(await metadata()).toEqual({
    contextFiles: [join(root, "pinned.md")],
    knowledgeBase: { folder },
  });
  const saved = await store.get("ada");
  expect(saved).toMatchObject({ identity: { role: "Edited" }, knowledgeBase: { folder } });
  expect((await store.list()).find((agent) => agent.id === "ada")?.knowledgeBase).toEqual({
    folder,
  });
});

it("carries the folder and imported flag through setting, pinned-file, restore and review writes", async () => {
  await store.save(draft("Imported"), undefined, { imported: true, contextFiles: [] });
  const folder = join(root, "docs");
  await store.setKnowledgeBase("imported", folder);
  const snapshot = (await store.versions("imported")).versions[0];
  await store.updateContextFiles("imported", async () => [join(root, "pinned.md")]);
  expect(await readJson(root, "imported", "agent.json")).toMatchObject({
    imported: true,
    knowledgeBase: { folder },
  });
  await store.setKnowledgeBase("imported", join(root, "other"));
  const restored = await store.restore("imported", snapshot.file);
  expect(restored).toMatchObject({ imported: true, knowledgeBase: { folder } });
  expect(await readJson(root, "imported", "agent.json")).toEqual({
    imported: true,
    contextFiles: [],
    knowledgeBase: { folder },
  });
  const renamed = await store.save({
    ...agentInput(restored),
    identity: { ...restored.identity, role: "Reviewed" },
  });
  expect(renamed.imported).toBeUndefined();
  expect(await readJson(root, "imported", "agent.json")).toEqual({
    contextFiles: [],
    knowledgeBase: { folder },
  });
});

it.each([
  undefined,
  "",
  "relative",
  7,
  {},
  [],
  "/bad\0path",
  "//host/share",
  String.raw`\\host\share`,
  "/" + "a".repeat(4096),
])("rejects invalid folder value %# without writes", async (folder) => {
  const before = await metadata(),
    history = await versions();
  await expect(async () => store.setKnowledgeBase("ada", folder)).rejects.toMatchObject({
    code: "invalid",
  });
  expect(await metadata()).toEqual(before);
  expect(await versions()).toEqual(history);
});

it.each([null, "../bad", "missing", ["ada"]])(
  "rejects invalid or absent agent id %#",
  async (id) => {
    await expect(async () => store.setKnowledgeBase(id, root)).rejects.toMatchObject({
      code: "invalid",
    });
  },
);

it.each([
  undefined,
  null,
  "folder",
  [],
  { folder: 1 },
  { folder: "relative" },
  { folder: "/bad\0path" },
  { folder: "//host/share" },
  { folder: "/" + "a".repeat(4096) },
])("ignores malformed saved knowledgeBase %# without hiding the agent", async (knowledgeBase) => {
  await fs.writeFile(
    join(root, "agents", "ada", "agent.json"),
    JSON.stringify({ contextFiles: [], knowledgeBase }),
  );
  const saved = (await store.get("ada"))!;
  expect(saved).not.toHaveProperty("knowledgeBase");
  expect(await store.has("ada")).toBe(true);
  expect((await store.list())[0]).not.toHaveProperty("knowledgeBase");
  await store.save(agentInput(saved));
  expect(await metadata()).toEqual({ contextFiles: [] });
});

it("uses a readable version label and summary for setting, changing and clearing the folder", async () => {
  const empty = versionState((await store.get("ada"))!);
  const first = { ...empty, knowledgeBase: { folder: join(root, "docs") } };
  const second = { ...empty, knowledgeBase: { folder: join(root, "books") } };
  for (const [older, newer, kind, summary] of [
    [empty, first, "added", "Added knowledge base folder."],
    [first, second, "changed", "Changed knowledge base folder."],
    [second, empty, "removed", "Removed knowledge base folder."],
  ] as const) {
    const changes = versionChanges(older, newer);
    expect(changes).toEqual([
      {
        field: "knowledgeBase",
        label: "knowledge base folder",
        kind,
        before: older.knowledgeBase?.folder ?? "",
        after: newer.knowledgeBase?.folder ?? "",
      },
    ]);
    expect(versionSummary(changes)).toBe(summary);
  }
});

it("loads old version files and restores both a folder and the old absence of a folder", async () => {
  const old = (await versions())[0];
  expect((await store.version("ada", old.file)).version).not.toHaveProperty("knowledgeBase");
  const folder = join(root, "docs");
  await store.setKnowledgeBase("ada", folder);
  const chosen = (await versions())[0];
  await store.setKnowledgeBase("ada", join(root, "books"));
  expect(await store.restore("ada", chosen.file)).toMatchObject({ knowledgeBase: { folder } });
  expect((await metadata()).knowledgeBase).toEqual({ folder });
  const history = await versions();
  expect(history).toHaveLength(4);
  expect(history[0].reason).toBe("restore");
  await store.restore("ada", chosen.file);
  expect(await versions()).toEqual(history);
  expect(await store.restore("ada", old.file)).not.toHaveProperty("knowledgeBase");
  expect(await metadata()).toEqual({ contextFiles: [] });
});

it("does not duplicate the current version when restoring after a folder change", async () => {
  const old = (await versions())[0];
  await store.setKnowledgeBase("ada", root);
  await store.restore("ada", old.file);
  expect(await versions()).toHaveLength(3);
});

it("never exports the folder and ignores knowledgeBase fields on new imports", async () => {
  const agent = await store.setKnowledgeBase("ada", join(root, "private-documents"));
  const { file } = buildExport([agent], [], [], agent.createdAt);
  expect(JSON.stringify(file)).not.toContain("knowledgeBase");
  expect(JSON.stringify(file)).not.toContain("private-documents");
  Object.assign(file, { knowledgeBase: agent.knowledgeBase });
  Object.assign(file.agents[0], { knowledgeBase: agent.knowledgeBase });
  Object.assign(file.agents[0].agent, { knowledgeBase: agent.knowledgeBase });
  const parsed = parseImport(JSON.stringify(file), root);
  expect(parsed.ok).toBe(true);
  expect(JSON.stringify(parsed)).not.toContain("knowledgeBase");
  const stores = await transferStores(join(root, "import"));
  expect((await importAgents(JSON.stringify(file), {}, stores)).errors).toEqual([]);
  expect(await stores.agents.get("ada")).not.toHaveProperty("knowledgeBase");
  expect(await readJson(stores.root, "ada", "agent.json")).not.toHaveProperty("knowledgeBase");
});

it.each([false, true])(
  "keeps the machine's existing folder on Import Replace with a supplied folder: %s",
  async (supplied) => {
    const folder = join(root, "local-docs");
    const agent = await store.setKnowledgeBase("ada", folder);
    const { file } = buildExport([agent], [], [], agent.createdAt);
    if (supplied) {
      Object.assign(file.agents[0], { knowledgeBase: { folder: join(root, "other-machine") } });
      Object.assign(file.agents[0].agent, {
        knowledgeBase: { folder: join(root, "other-machine") },
      });
    }
    file.agents[0].agent.identity.role = "Imported role";
    const stores = await transferStores(root);
    expect((await importAgents(JSON.stringify(file), { a1: "replace" }, stores)).errors).toEqual(
      [],
    );
    expect(await store.get("ada")).toMatchObject({
      imported: true,
      identity: { role: "Imported role" },
      knowledgeBase: { folder },
    });
    expect(await metadata()).toEqual({
      contextFiles: [],
      imported: true,
      knowledgeBase: { folder },
    });
  },
);
