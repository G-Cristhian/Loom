import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TemplateFileStore } from "../src/template-files.js";
import { formatTemplate, MAX_TEMPLATE_NAME, MAX_TEMPLATE_TEXT, parseTemplate } from "../src/templates/template.js";
import { MAX_MESSAGE_TEXT } from "../src/sessions/session.js";

let root: string;
let directory: string;
let store: TemplateFileStore;
const input = { name: "Research brief", text: "  Research this.\n\nKeep the spacing.\n" };
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-templates-"));
  directory = join(root, "templates");
  store = new TemplateFileStore(root);
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

it("lists a missing folder as empty and creates it only on save", async () => {
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(root)).toEqual([]);
  const saved = await store.save(input);
  const path = join(directory, "research-brief.md");
  expect(saved).toEqual({ ...input, id: "research-brief", updatedAt: (await fs.stat(path)).mtime.toISOString() });
  expect(await fs.readFile(path, "utf8")).toBe('---\nname: "Research brief"\n---\n' + input.text);
  expect(await store.list()).toEqual([saved]);
});

it("updates, renames the file, reads mtime, and deletes", async () => {
  const saved = await store.save(input);
  const updated = await store.save({ ...input, text: "Edited" }, saved.id);
  expect(updated).toMatchObject({ id: saved.id, text: "Edited" });
  expect(await fs.readdir(directory)).toEqual(["research-brief.md"]);
  const renamed = await store.save({ name: "A new name", text: "Edited" }, saved.id);
  expect(await fs.readdir(directory)).toEqual(["a-new-name.md"]);
  expect(renamed.id).toBe("a-new-name");
  const time = new Date("2026-01-01T00:00:00.000Z");
  await fs.utimes(join(directory, "a-new-name.md"), time, time);
  expect(await store.list()).toEqual([{ ...renamed, updatedAt: time.toISOString() }]);
  await store.delete(renamed.id);
  await store.delete(renamed.id);
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(directory)).toEqual([]);
});

it("queues clashing saves, preserves suffixes on edit, and avoids clashes on rename", async () => {
  const [first, second, third] = await Promise.all([store.save(input), store.save(input), store.save(input)]);
  expect([first.id, second.id, third.id]).toEqual(["research-brief", "research-brief-2", "research-brief-3"]);
  await store.delete(first.id);
  expect((await store.save({ ...input, text: "Updated" }, second.id)).id).toBe(second.id);
  const other = await store.save({ name: "Other", text: "Other text" });
  expect((await store.save(input, other.id)).id).toBe(first.id);
  expect((await store.save({ name: "Research: brief", text: "Renamed" }, second.id)).id).toBe(second.id);
  expect(await fs.readdir(directory)).toEqual(["research-brief-2.md", "research-brief-3.md", "research-brief.md"]);
});

it.each(['Research: #1 "quoted"', "Café 日本語", "  Padded name  "])("round-trips names and preserves text: %s", async (name) => {
  expect(parseTemplate(formatTemplate({ ...input, name }), "fallback")).toEqual({ ...input, name });
  const saved = await store.save({ ...input, name });
  expect(saved.name).toBe(name.trim());
  expect(await store.list()).toEqual([saved]);
});

it("lists hand-written Markdown and the simple unquoted header, sorted by name then id", async () => {
  await fs.mkdir(directory);
  await fs.writeFile(join(directory, "zebra.md"), "# Hand-written\nWhole file\n");
  await fs.writeFile(join(directory, "bom.md"), "\ufeffWhole file including its BOM");
  await fs.writeFile(join(directory, "b.md"), "---\nname: Alpha\n---\nUnquoted");
  await fs.writeFile(join(directory, "a.md"), '---\r\nname: "alpha"\r\n---\r\nWindows\r\n');
  expect((await store.list()).map(({ id, name, text }) => ({ id, name, text }))).toEqual([
    { id: "a", name: "alpha", text: "Windows\r\n" }, { id: "b", name: "Alpha", text: "Unquoted" },
    { id: "bom", name: "bom", text: "\ufeffWhole file including its BOM" },
    { id: "zebra", name: "zebra", text: "# Hand-written\nWhole file\n" },
  ]);
});

it("skips unreadable, oversized, non-regular, broken and invalid files without hiding valid templates", async () => {
  const saved = await store.save(input);
  await fs.writeFile(join(directory, "unreadable.md"), "Unreadable");
  await fs.writeFile(join(directory, "oversized.md"), "x".repeat(100_000));
  await fs.writeFile(join(directory, "too-long.md"), "x".repeat(MAX_TEMPLATE_TEXT + 1));
  await fs.mkdir(join(directory, "folder.md"));
  await fs.symlink(join(directory, "missing"), join(directory, "broken-link.md"));
  await fs.symlink(join(directory, `${saved.id}.md`), join(directory, "linked.md"));
  await fs.writeFile(join(directory, "broken.md"), '---\nname: "unclosed\n---\nText');
  await fs.writeFile(join(directory, "incomplete.md"), '---\nname: Incomplete\nText');
  await fs.writeFile(join(directory, "invalid-utf8.md"), Buffer.from([0xff]));
  await fs.writeFile(join(directory, "empty.md"), " ");
  await fs.writeFile(join(directory, "Bad Id.md"), "Invalid slug");
  const read = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation((...args: Parameters<typeof fs.readFile>) => {
    if (args[0] === join(directory, "unreadable.md")) return Promise.reject(Object.assign(new Error("private"), { code: "EACCES" }));
    return read(...args);
  });
  expect(await store.list()).toEqual([saved]);
});

it("accepts the shared composer limit and the name limit", async () => {
  expect(MAX_TEMPLATE_TEXT).toBe(MAX_MESSAGE_TEXT);
  const saved = await store.save({ name: "a".repeat(MAX_TEMPLATE_NAME), text: "😀".repeat(MAX_TEMPLATE_TEXT / 2) });
  expect(await store.list()).toEqual([saved]);
});

it.each([
  null, [], {}, { name: "", text: "Text" }, { name: "  ", text: "Text" },
  { name: "a".repeat(MAX_TEMPLATE_NAME + 1), text: "Text" },
  { name: "Name\n", text: "Text" }, { name: "Name\0", text: "Text" }, { name: "Name\u0085", text: "Text" },
  { name: "Name", text: "" }, { name: "Name", text: "\n\t " }, { name: "Name", text: 1 },
  { name: "Name", text: "x".repeat(MAX_TEMPLATE_TEXT + 1) },
])("rejects invalid input %# before creating a folder", async (value) => {
  await expect(store.save(value)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(root)).toEqual([]);
});

it.each(["", "../escape", "Bad", "a/b", "a--b", "a".repeat(65), null, 1])("rejects bad ids: %j", async (id) => {
  await expect(store.save(input, id)).rejects.toMatchObject({ code: "invalid" });
  await expect(store.delete(id)).rejects.toMatchObject({ code: "invalid" });
});

it("rejects updates of missing ids without creating a folder", async () => {
  await expect(store.save(input, "missing")).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(root)).toEqual([]);
});

it("leaves the old file intact and cleans temporary files when a rename write fails", async () => {
  const saved = await store.save(input);
  const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("write failed"));
  await expect(store.save({ ...input, name: "Renamed" }, saved.id)).rejects.toThrow("write failed");
  expect(await store.list()).toEqual([saved]);
  expect(await fs.readdir(directory)).toEqual(["research-brief.md"]);
  rename.mockRestore();
  expect((await store.save({ ...input, name: "Renamed" }, saved.id)).id).toBe("renamed");
});

it.each(["file", "symlink"])("rejects an unsafe templates directory: %s", async (kind) => {
  if (kind === "file") await fs.writeFile(directory, "File");
  else { await fs.mkdir(join(root, "target")); await fs.symlink(join(root, "target"), directory); }
  await expect(store.list()).rejects.toMatchObject({ code: "storage" });
  await expect(store.save(input)).rejects.toMatchObject({ code: "storage" });
});

it("does not delete a directory or follow a symlink with a template filename", async () => {
  const saved = await store.save(input);
  await fs.mkdir(join(directory, "folder.md"));
  await fs.symlink(join(directory, `${saved.id}.md`), join(directory, "link.md"));
  for (const id of ["folder", "link"]) await expect(store.delete(id)).rejects.toMatchObject({ code: "storage" });
  expect(await store.list()).toEqual([saved]);
});
