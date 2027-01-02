import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentFileStore } from "../src/agent-files.js";
import { buildKnowledgeIndex } from "../src/knowledge-index.js";
import { knowledgeIndexChanged, parseKnowledgeIndex } from "../src/agents/knowledge-index.js";
import { listKnowledgeBaseFiles } from "../src/knowledge-base-files.js";
import { extractKnowledgeText } from "../src/knowledge-extract.js";
import { draft, fakeKeychain } from "./agent-fixtures.js";
let root: string, folder: string, store: AgentFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-index-"));
  folder = join(root, "docs");
  await fs.mkdir(folder);
  store = new AgentFileStore(root, fakeKeychain(), root);
  await store.initialize();
  await store.save(draft());
  await store.setKnowledgeBase("ada", folder);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const path = () => join(root, "agents", "ada", "knowledge");
const write = (name: string, text = "A made-up lighthouse floats on soup.") =>
  fs.writeFile(join(folder, name), text);

it("reuses unchanged chunks, rereads changed files and removes deleted files", async () => {
  await write("a.txt");
  await write("b.md");
  await write("removed.txt");
  const first = await buildKnowledgeIndex(folder),
    extract = vi.fn(extractKnowledgeText);
  const second = await buildKnowledgeIndex(folder, first, { extract });
  expect(extract).not.toHaveBeenCalled();
  expect(second.chunks).toEqual(first.chunks);
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), first)).toBe(false);
  await write("b.md", "A fictional new story.");
  await fs.rm(join(folder, "removed.txt"));
  await write("new.txt");
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), first)).toBe(true);
  const third = await buildKnowledgeIndex(folder, first, { extract });
  expect(extract.mock.calls.map((call) => call[1])).toEqual(["b.md", "new.txt"]);
  expect(Object.keys(third.files)).toEqual(["a.txt", "b.md", "new.txt"]);
  expect(third.chunks.find((chunk) => chunk.file === "a.txt")).toEqual(first.chunks[0]);
  expect(third.chunks.some((chunk) => chunk.file === "removed.txt")).toBe(false);
});
it("detects mtime-only changes and force rereads every file", async () => {
  await write("a.txt");
  await write("b.txt");
  const first = await buildKnowledgeIndex(folder);
  await fs.utimes(join(folder, "a.txt"), new Date(), new Date(Date.now() + 5000));
  const extract = vi.fn(extractKnowledgeText);
  await buildKnowledgeIndex(folder, first, { extract });
  expect(extract.mock.calls.map((call) => call[1])).toEqual(["a.txt"]);
  extract.mockClear();
  await buildKnowledgeIndex(folder, first, { extract, force: true });
  expect(extract).toHaveBeenCalledTimes(2);
});
it("starts fresh when the folder changes, even if metadata matches", async () => {
  await write("a.txt");
  const first = await buildKnowledgeIndex(folder);
  const extract = vi.fn(extractKnowledgeText);
  const next = await buildKnowledgeIndex(
    folder,
    { ...first, folder: join(root, "elsewhere") },
    { extract },
  );
  expect(extract).toHaveBeenCalledOnce();
  expect(next.folder).toBe(folder);
});
it("uses exactly the supported listing and preserves per-file problems without aborting", async () => {
  await write("a.txt");
  await write("empty.md", " \t\n");
  await write("broken.pdf", "pretend invalid PDF");
  await write("other.csv");
  await write(".hidden.txt");
  await fs.mkdir(join(folder, "nested"));
  await write("nested/note.md");
  await fs.symlink(join(folder, "a.txt"), join(folder, "link.txt"));
  const large = await fs.open(join(folder, "large.txt"), "w");
  await large.truncate(20 * 1024 * 1024 + 1);
  await large.close();
  const listing = await listKnowledgeBaseFiles(folder),
    index = await buildKnowledgeIndex(folder);
  expect(listing.status).toBe("ok");
  if (listing.status !== "ok") return;
  expect(Object.keys(index.files)).toEqual(listing.files.map((file) => file.path));
  expect(index.files["empty.md"].status).toBe("noText");
  expect(index.files["broken.pdf"].status).toBe("error");
  expect(index.files["large.txt"].status).toBe("tooLarge");
  expect(index.chunks).toHaveLength(2);
  expect(parseKnowledgeIndex(index)).toEqual(index);
});
it("stops extraction at the cap and recovers omitted files after a large file is removed", async () => {
  await write("a.txt", "x".repeat(9_100_000));
  await write("b.pdf");
  await write("c.docx");
  const extract = vi.fn(extractKnowledgeText),
    index = await buildKnowledgeIndex(folder, undefined, { extract });
  expect(extract.mock.calls.map((call) => call[1])).toEqual(["a.txt"]);
  expect(index.chunks).toHaveLength(20_000);
  expect(index.truncated).toBe(true);
  expect(index.files["a.txt"]).toMatchObject({ chunks: 20_000, truncated: true });
  expect(index.files["b.pdf"]).toMatchObject({ chunks: 0, truncated: true });
  expect(index.files["c.docx"]).toMatchObject({ chunks: 0, truncated: true });
  expect(parseKnowledgeIndex(index)).toEqual(index);
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), index)).toBe(false);
  extract.mockClear();
  const reused = await buildKnowledgeIndex(folder, index, { extract });
  expect(extract.mock.calls.map((call) => call[1])).toEqual(["a.txt"]);
  expect(reused.truncated).toBe(true);
  expect(reused.chunks).toEqual(index.chunks);
  await fs.rm(join(folder, "a.txt"));
  const recovered = vi.fn(async () => ({
    status: "ok" as const,
    text: "A fictional recovered document.",
  }));
  const next = await buildKnowledgeIndex(folder, reused, { extract: recovered });
  expect(recovered.mock.calls).toHaveLength(2);
  expect(next.chunks).toHaveLength(2);
  expect(next.truncated).toBe(false);
  expect(Object.values(next.files).some((file) => file.truncated)).toBe(false);
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), next)).toBe(false);
});
it("retries error entries with unchanged metadata on the next check", async () => {
  await write("a.txt");
  const first = await buildKnowledgeIndex(folder, undefined, {
    extract: async () => ({ status: "error" }),
  });
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), first)).toBe(true);
  const extract = vi.fn(extractKnowledgeText),
    next = await buildKnowledgeIndex(folder, first, { extract });
  expect(extract).toHaveBeenCalledOnce();
  expect(next.files["a.txt"].status).toBe("ok");
  expect(knowledgeIndexChanged(folder, await listKnowledgeBaseFiles(folder), next)).toBe(false);
});
it("does not mark exactly 20,000 chunks truncated", async () => {
  await write("a.txt", "x".repeat(500 + 450 * 19_999));
  const index = await buildKnowledgeIndex(folder);
  expect(index.chunks).toHaveLength(20_000);
  expect(index.truncated).toBe(false);
});
it.each(["{", "null", '{"version":2}', '{"version":1,"files":{},"chunks":[]}'])(
  "treats malformed or unsupported cache %s as not indexed",
  async (raw) => {
    expect(await store.readKnowledgeIndex("ada")).toBeUndefined();
    await fs.mkdir(path());
    await fs.writeFile(join(path(), "chunks.json"), raw);
    expect(await store.readKnowledgeIndex("ada")).toBeUndefined();
    expect((await store.get("ada"))?.id).toBe("ada");
  },
);
it("rejects malformed entries, counts and chunk paths", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder);
  for (const mutate of [
    (copy: typeof index) => {
      copy.files["a.txt"].mtimeMs = NaN;
    },
    (copy: typeof index) => {
      copy.files["a.txt"].chunks = 4;
    },
    (copy: typeof index) => {
      copy.chunks[0].file = "../a.txt";
    },
    (copy: typeof index) => {
      copy.chunks[0].text = " ";
    },
    (copy: typeof index) => {
      copy.chunks[0].index = 7;
    },
    (copy: typeof index) => {
      copy.chunks[0].id = "wrong";
    },
  ]) {
    const copy = structuredClone(index);
    mutate(copy);
    expect(parseKnowledgeIndex(copy)).toBeUndefined();
  }
});
it("writes atomically with private permissions, sweeps stale temps and ignores knowledge in agent history", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder);
  const before = await store.get("ada"),
    versions = await store.versions("ada");
  expect(await store.writeKnowledgeIndex("ada", index, () => true)).toBe(true);
  expect(await fs.readFile(join(path(), "chunks.json"), "utf8")).toBe(JSON.stringify(index));
  const read = vi.spyOn(fs, "readFile");
  expect(await store.readKnowledgeIndex("ada")).toEqual(index);
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
  expect((await fs.stat(join(path(), "chunks.json"))).mode & 0o777).toBe(0o600);
  expect(await fs.readdir(path())).toEqual(["chunks.json"]);
  await fs.writeFile(join(path(), ".tmp-interrupted"), "fake temporary data");
  await store.initialize();
  expect(await fs.readdir(path())).toEqual(["chunks.json"]);
  expect(await store.get("ada")).toEqual(before);
  expect(await store.versions("ada")).toEqual(versions);
  expect(JSON.stringify(await store.version("ada", versions.versions[0].file))).not.toContain(
    "A made-up",
  );
});
it("keeps the previous index and removes temporary files after a failed atomic rename", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder);
  await store.writeKnowledgeIndex("ada", index, () => true);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("pretend disk failure"));
  await expect(
    store.writeKnowledgeIndex(
      "ada",
      { ...index, updatedAt: new Date(Date.now() + 1000).toISOString() },
      () => true,
    ),
  ).rejects.toThrow();
  expect(await store.readKnowledgeIndex("ada")).toEqual(index);
  expect(await fs.readdir(path())).toEqual(["chunks.json"]);
});
it("clears the index on folder changes, removal and version restoration", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder),
    chosen = (await store.versions("ada")).versions[0];
  await store.writeKnowledgeIndex("ada", index, () => true);
  await store.setKnowledgeBase("ada", join(root, "other"));
  expect(await store.readKnowledgeIndex("ada")).toBeUndefined();
  await store.restore("ada", chosen.file);
  expect((await store.get("ada"))?.knowledgeBase?.folder).toBe(folder);
  expect(await store.readKnowledgeIndex("ada")).toBeUndefined();
  await store.writeKnowledgeIndex("ada", index, () => true);
  const initial = (await store.versions("ada")).versions.at(-1)!;
  await store.restore("ada", initial.file);
  expect((await store.get("ada"))?.knowledgeBase).toBeUndefined();
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
  await store.setKnowledgeBase("ada", folder);
  await store.writeKnowledgeIndex("ada", index, () => true);
  await store.setKnowledgeBase("ada", null);
  await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
});
it("refuses stale commits and never recreates a deleted agent", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder);
  expect(await store.writeKnowledgeIndex("ada", index, () => false)).toBe(false);
  await store.writeKnowledgeIndex("ada", index, () => true);
  await store.delete("ada");
  expect(await store.readKnowledgeIndex("ada")).toBeUndefined();
  expect(await store.writeKnowledgeIndex("ada", index, () => true)).toBe(false);
  await expect(fs.stat(join(root, "agents", "ada"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("drops the parsed cache when restoring a version with the same folder", async () => {
  await write("a.txt");
  const index = await buildKnowledgeIndex(folder);
  const chosen = (await store.versions("ada")).versions[0];
  await store.writeKnowledgeIndex("ada", index, () => true);
  await store.restore("ada", chosen.file);
  const read = vi.spyOn(fs, "readFile");
  expect(await store.readKnowledgeIndex("ada")).toEqual(index);
  expect(read.mock.calls.filter(([path]) => String(path).endsWith("chunks.json"))).toHaveLength(1);
});

it("reuses complete files but rereads partial files in a truncated index", async () => {
  await write("a.txt");
  await write("b.txt");
  const previous = await buildKnowledgeIndex(folder);
  previous.truncated = true;
  previous.files["b.txt"].truncated = true;
  previous.files["b.txt"].chunks = 0;
  previous.chunks = previous.chunks.filter((chunk) => chunk.file === "a.txt");
  const extract = vi.fn(extractKnowledgeText),
    next = await buildKnowledgeIndex(folder, previous, { extract });
  expect(extract.mock.calls.map((call) => call[1])).toEqual(["b.txt"]);
  expect(next.chunks).toHaveLength(2);
  expect(next.truncated).toBe(false);
});
