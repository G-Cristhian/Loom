import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { buildKnowledgeIndex } from "../src/knowledge-index.js";
import type { KnowledgeIndex } from "../src/agents/knowledge-index.js";
import { KNOWLEDGE_MODEL, KNOWLEDGE_DTYPE } from "../src/agents/knowledge-vectors.js";
import { draft, fakeKeychain } from "./agent-fixtures.js";
import { fakeEmbedder, fakeVector } from "./knowledge-embed-fixtures.js";
import { KnowledgeSearch } from "../src/knowledge-search.js";

const mock = vi.hoisted(() => ({ endian: "LE" as "LE" | "BE" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  endianness: () => mock.endian,
}));

let root: string,
  folder: string,
  directory: string,
  store: AgentFileStore,
  index: KnowledgeIndex,
  vectors: Float32Array;
beforeEach(async () => {
  mock.endian = "LE";
  root = await fs.mkdtemp(join(tmpdir(), "loom-vectors-"));
  folder = join(root, "docs");
  await fs.mkdir(folder);
  await fs.writeFile(join(folder, "a.txt"), "First fictional document.");
  await fs.writeFile(join(folder, "b.md"), "Second fictional document.");
  store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
  await store.setKnowledgeBase("ada", folder);
  index = await buildKnowledgeIndex(folder);
  await store.writeKnowledgeIndex("ada", index, () => true);
  vectors = Float32Array.from(index.chunks.flatMap((chunk) => [...fakeVector(chunk.text)]));
  directory = join(root, "agents", "ada", "knowledge");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const save = () => store.writeKnowledgeVectors("ada", index, vectors, () => true);
const metadata = async () => JSON.parse(await fs.readFile(join(directory, "vectors.json"), "utf8"));

it.each(["read", "write"])(
  "shares the parsed index cache with vector %s operations",
  async (first) => {
    await save();
    store = new AgentFileStore(root, fakeKeychain(), root);
    const read = vi.spyOn(fs, "readFile");
    const parse = vi.spyOn(JSON, "parse");
    const raw = JSON.stringify(index);
    if (first === "write") expect(await save()).toBe(true);
    else expect(await store.readKnowledgeVectors("ada")).toBeDefined();
    expect(await store.readKnowledgeIndex("ada")).toEqual(index);
    expect(await save()).toBe(true);
    expect(await store.readKnowledgeVectors("ada")).toEqual({
      chunks: index.chunks,
      ids: index.chunks.map((chunk) => chunk.id),
      vectors,
    });
    expect(await store.readKnowledgeVectors("ada")).toBeDefined();
    expect(read.mock.calls.filter(([path]) => String(path).endsWith("chunks.json"))).toHaveLength(
      1,
    );
    expect(parse.mock.calls.filter(([value]) => value === raw)).toHaveLength(1);
  },
);

it("keeps the cached index when a staged chunk write is cancelled", async () => {
  await save();
  const next = { ...index, updatedAt: new Date(Date.now() + 1000).toISOString() };
  let current = true;
  const write = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    await write(...args);
    current = false;
  });
  expect(await store.writeKnowledgeIndex("ada", next, () => current)).toBe(false);
  expect(await store.readKnowledgeIndex("ada")).toBe(index);
  expect(await fs.readFile(join(directory, "chunks.json"), "utf8")).toBe(JSON.stringify(index));
  expect(await store.readKnowledgeVectors("ada")).toBeDefined();
});

it("round trips contiguous rows in chunk order as little-endian floats with private permissions", async () => {
  const rename = vi.spyOn(fs, "rename");
  expect(await save()).toBe(true);
  expect(rename.mock.calls.map(([, to]) => to)).toEqual([
    join(directory, "vectors.bin"),
    join(directory, "vectors.json"),
  ]);
  expect(await metadata()).toEqual({
    version: 1,
    model: KNOWLEDGE_MODEL,
    dtype: KNOWLEDGE_DTYPE,
    dimensions: 384,
    folder,
    updatedAt: expect.any(String),
    ids: index.chunks.map((chunk) => chunk.id),
  });
  const binary = await fs.readFile(join(directory, "vectors.bin"));
  expect(binary.length).toBe(2 * 384 * 4);
  expect(binary.readFloatLE(384 * 4)).toBe(vectors[384]);
  expect(await store.readKnowledgeVectors("ada")).toEqual({
    chunks: index.chunks,
    ids: index.chunks.map((chunk) => chunk.id),
    vectors,
  });
  for (const file of ["vectors.json", "vectors.bin"])
    expect((await fs.stat(join(directory, file))).mode & 0o777).toBe(0o600);
});
it.each([0, 4, 2 * 384 * 4 - 1, 2 * 384 * 4 + 4])(
  "treats a binary length of %i as missing",
  async (length) => {
    await save();
    await fs.writeFile(join(directory, "vectors.bin"), Buffer.alloc(length));
    expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  },
);
it.each([
  { version: 2 },
  { model: "another-model" },
  { dtype: "fp32" },
  { dimensions: 12 },
  { folder: "/another-folder" },
  { updatedAt: "invalid" },
  { ids: [] },
  { ids: ["bad", "bad"] },
  { ids: null },
])("rejects mismatched metadata %j", async (change) => {
  await save();
  await fs.writeFile(
    join(directory, "vectors.json"),
    JSON.stringify({ ...(await metadata()), ...change }),
  );
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
});
it("rejects reordered ids and stale chunks", async () => {
  await save();
  const data = await metadata();
  await fs.writeFile(
    join(directory, "vectors.json"),
    JSON.stringify({ ...data, ids: [...data.ids].reverse() }),
  );
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  await save();
  await fs.writeFile(join(folder, "a.txt"), "Changed fictional document.");
  await store.writeKnowledgeIndex("ada", await buildKnowledgeIndex(folder), () => true);
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  expect(await save()).toBe(false);
});
it.each(["vectors.json", "vectors.bin", "chunks.json"])(
  "treats missing, malformed and linked %s as missing",
  async (name) => {
    await save();
    const path = join(directory, name);
    store = new AgentFileStore(root, fakeKeychain(), root);
    await fs.writeFile(path, "not valid data");
    expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
    await fs.rm(path);
    expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
    const target = join(root, "fake-target");
    await fs.writeFile(target, "fake");
    await fs.symlink(target, path);
    expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  },
);
it("rejects non-finite floats", async () => {
  await save();
  const bytes = await fs.readFile(join(directory, "vectors.bin"));
  bytes.writeFloatLE(NaN, 0);
  await fs.writeFile(join(directory, "vectors.bin"), bytes);
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
});
it("supports an empty chunk index without model output", async () => {
  await fs.rm(folder, { recursive: true });
  await fs.mkdir(folder);
  index = await buildKnowledgeIndex(folder);
  vectors = new Float32Array();
  await store.writeKnowledgeIndex("ada", index, () => true);
  await save();
  expect(await store.readKnowledgeVectors("ada")).toEqual({ chunks: [], ids: [], vectors });
});
it.each(["cancel", "remove", "delete", "folder"])(
  "rejects a queued stale write after %s without recreating knowledge",
  async (action) => {
    let current = true;
    if (action === "cancel") {
      current = false;
      await fs.rm(directory, { recursive: true });
    }
    if (action === "remove") await store.setKnowledgeBase("ada", null);
    if (action === "delete") await store.delete("ada");
    if (action === "folder") await store.setKnowledgeBase("ada", join(root, "other"));
    expect(await store.writeKnowledgeVectors("ada", index, vectors, () => current)).toBe(false);
    await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  },
);
it("stages both files before replacement and cleans up a failed stage", async () => {
  await save();
  const before = await fs.readFile(join(directory, "vectors.bin"));
  const write = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    if (typeof args[1] === "string") throw new Error("fake full disk");
    return write(...args);
  });
  vectors.fill(-1);
  await expect(save()).rejects.toThrow("fake full disk");
  expect(await fs.readFile(join(directory, "vectors.bin"))).toEqual(before);
  expect((await fs.readdir(directory)).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
});
it("sweeps interrupted vector writes on startup", async () => {
  await save();
  await fs.writeFile(join(directory, ".tmp-vector-bin"), "temporary");
  await fs.writeFile(join(directory, ".tmp-vector-json"), "temporary");
  await store.initialize();
  expect((await fs.readdir(directory)).sort()).toEqual([
    "chunks.json",
    "vectors.bin",
    "vectors.json",
  ]);
  expect(await store.readKnowledgeVectors("ada")).toBeDefined();
});
it("drops staged vector files if cancellation arrives before replacement", async () => {
  let current = true;
  const write = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    await write(...args);
    current = false;
  });
  expect(await store.writeKnowledgeVectors("ada", index, vectors, () => current)).toBe(false);
  expect(await fs.readdir(directory)).toEqual(["chunks.json"]);
});

it("checks metadata and exact size without reading vectors.bin or reparsing chunks", async () => {
  await save();
  const read = vi.spyOn(fs, "readFile");
  expect(await store.knowledgeVectorsReady("ada", index)).toBe(true);
  expect(read.mock.calls.map(([path]) => String(path))).toEqual([join(directory, "vectors.json")]);
  await fs.truncate(join(directory, "vectors.bin"), 4);
  expect(await store.knowledgeVectorsReady("ada", index)).toBe(false);
});
it.each([false, true])(
  "decodes LE floats directly, copying only an unaligned buffer (unaligned: %s)",
  async (unaligned) => {
    await save();
    const bytes = await fs.readFile(join(directory, "vectors.bin"));
    const backing = Buffer.alloc(bytes.length + 4);
    bytes.copy(backing, unaligned ? 1 : 0);
    const buffer = backing.subarray(unaligned ? 1 : 0, (unaligned ? 1 : 0) + bytes.length);
    const original = fs.readFile.bind(fs);
    vi.spyOn(fs, "readFile").mockImplementation((...args) =>
      String(args[0]).endsWith("vectors.bin") ? Promise.resolve(buffer) : original(...args),
    );
    const result = (await store.readKnowledgeVectors("ada"))!;
    expect(result.vectors).toEqual(vectors);
    expect(result.vectors.byteOffset % 4).toBe(0);
    if (!unaligned) {
      expect(result.vectors.buffer).toBe(buffer.buffer);
      expect(result.vectors.byteOffset).toBe(buffer.byteOffset);
    } else expect(result.vectors.buffer).not.toBe(buffer.buffer);
  },
);

it("round trips little-endian disk bytes on a big-endian host", async () => {
  mock.endian = "BE";
  expect(await save()).toBe(true);
  const bytes = await fs.readFile(join(directory, "vectors.bin"));
  expect(bytes.readFloatLE(0)).toBe(vectors[0]);
  expect((await store.readKnowledgeVectors("ada"))!.vectors).toEqual(vectors);
});
it("writes an LE subarray without copying its backing buffer or adjacent rows", async () => {
  const backing = new Float32Array(vectors.length + 8).fill(-100);
  backing.set(vectors, 4);
  vectors = backing.subarray(4, vectors.length + 4);
  const write = vi.spyOn(fs, "writeFile");
  expect(await save()).toBe(true);
  const bytes = write.mock.calls.find(([, contents]) => Buffer.isBuffer(contents))![1] as Buffer;
  expect(bytes.buffer).toBe(vectors.buffer);
  expect(bytes.byteOffset).toBe(vectors.byteOffset);
  expect(bytes.byteLength).toBe(vectors.byteLength);
  expect((await store.readKnowledgeVectors("ada"))!.vectors).toEqual(vectors);
});

it("reuses decoded vectors on the second search without reading vectors.bin", async () => {
  await save();
  const search = new KnowledgeSearch(store, fakeEmbedder()),
    read = vi.spyOn(fs, "readFile");
  expect(await search.search("ada", "question")).toHaveLength(2);
  expect(await search.search("ada", "next question")).toHaveLength(2);
  expect(read.mock.calls.filter(([path]) => String(path).endsWith("vectors.bin"))).toHaveLength(1);
});

it("invalidates decoded vectors after a successful write", async () => {
  await save();
  const previous = await store.readKnowledgeVectors("ada");
  vectors.fill(0.5);
  await save();
  const read = vi.spyOn(fs, "readFile"),
    next = await store.readKnowledgeVectors("ada");
  expect(next).not.toBe(previous);
  expect(next!.vectors).toEqual(vectors);
  expect(read.mock.calls.filter(([path]) => String(path).endsWith("vectors.bin"))).toHaveLength(1);
});

it.each(["reset", "delete", "restore"])(
  "clears decoded vectors on %s even when the same ids reappear",
  async (action) => {
    await save();
    const previous = await store.readKnowledgeVectors("ada");
    const backup = join(root, "backup");
    await fs.cp(join(root, "agents", "ada"), backup, { recursive: true });
    if (action === "reset") await store.setKnowledgeBase("ada", null);
    if (action === "delete") await store.delete("ada");
    if (action === "restore")
      await store.restore("ada", (await store.versions("ada")).versions[0].file);
    await fs.cp(backup, join(root, "agents", "ada"), { recursive: true });
    const read = vi.spyOn(fs, "readFile"),
      next = await store.readKnowledgeVectors("ada");
    expect(next).toEqual(previous);
    expect(next).not.toBe(previous);
    expect(read.mock.calls.filter(([path]) => String(path).endsWith("vectors.bin"))).toHaveLength(
      1,
    );
  },
);

it("never returns a cached row for a changed index or stale metadata", async () => {
  await save();
  await store.readKnowledgeVectors("ada");
  await fs.writeFile(join(folder, "a.txt"), "Another fictional document.");
  await store.writeKnowledgeIndex("ada", await buildKnowledgeIndex(folder), () => true);
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
  await store.writeKnowledgeIndex("ada", index, () => true);
  expect(await store.readKnowledgeVectors("ada")).toBeDefined();
  await fs.writeFile(
    join(directory, "vectors.json"),
    JSON.stringify({ ...(await metadata()), ids: [] }),
  );
  expect(await store.readKnowledgeVectors("ada")).toBeUndefined();
});

it("keeps only the two most recently used agents in the decoded cache", async () => {
  await save();
  for (const name of ["Bea", "Cy"]) {
    const agent = await store.save(draft(name));
    await store.setKnowledgeBase(agent.id, folder);
    await store.writeKnowledgeIndex(agent.id, index, () => true);
    await store.writeKnowledgeVectors(agent.id, index, vectors, () => true);
  }
  const ada = await store.readKnowledgeVectors("ada"),
    bea = await store.readKnowledgeVectors("bea");
  expect((await store.readKnowledgeVectors("ada"))!.vectors).toBe(ada!.vectors);
  const cy = await store.readKnowledgeVectors("cy"),
    read = vi.spyOn(fs, "readFile");
  expect((await store.readKnowledgeVectors("ada"))!.vectors).toBe(ada!.vectors);
  expect((await store.readKnowledgeVectors("cy"))!.vectors).toBe(cy!.vectors);
  const nextBea = await store.readKnowledgeVectors("bea");
  expect(nextBea!.vectors).not.toBe(bea!.vectors);
  expect(nextBea).toEqual(bea);
  expect(
    read.mock.calls
      .filter(([path]) => String(path).endsWith("vectors.bin"))
      .map(([path]) => String(path)),
  ).toEqual([join(root, "agents", "bea", "knowledge", "vectors.bin")]);
  expect((await store.readKnowledgeVectors("ada"))!.vectors).not.toBe(ada!.vectors);
});

it("refreshes cached chunk metadata without changing a previously returned snapshot", async () => {
  await save();
  const previous = (await store.readKnowledgeVectors("ada"))!;
  const refreshedIndex = {
    ...index,
    chunks: index.chunks.map((chunk) => ({ ...chunk, file: "renamed.txt" })),
  };
  await store.writeKnowledgeIndex("ada", refreshedIndex, () => true);
  const read = vi.spyOn(fs, "readFile"),
    next = (await store.readKnowledgeVectors("ada"))!;
  expect(next).not.toBe(previous);
  expect(next.chunks).toBe(refreshedIndex.chunks);
  expect(previous.chunks).toBe(index.chunks);
  expect(next.vectors).toBe(previous.vectors);
  expect(read.mock.calls.filter(([path]) => String(path).endsWith("vectors.bin"))).toHaveLength(0);
});

it.each([
  "missing agent",
  "no folder",
  "no index",
  "empty index",
  "wrong folder",
  "missing metadata",
])("search skips %s through the vector store without embedding", async (reason) => {
  await save();
  if (reason === "no folder") await store.setKnowledgeBase("ada", null);
  if (reason === "no index") await fs.rm(join(directory, "chunks.json"));
  if (reason === "empty index") {
    const empty = { ...index, chunks: [] };
    await store.writeKnowledgeIndex("ada", empty, () => true);
    await store.writeKnowledgeVectors("ada", empty, new Float32Array(), () => true);
  }
  if (reason === "wrong folder")
    await fs.writeFile(
      join(directory, "chunks.json"),
      JSON.stringify({ ...index, folder: join(root, "other") }),
    );
  if (reason === "missing metadata") await fs.rm(join(directory, "vectors.json"));
  store = new AgentFileStore(root, fakeKeychain(), root);
  const embedder = fakeEmbedder(),
    search = new KnowledgeSearch(store, embedder);
  expect(await search.search(reason === "missing agent" ? "missing" : "ada", "question")).toEqual(
    [],
  );
  expect(embedder.embed).not.toHaveBeenCalled();
});
