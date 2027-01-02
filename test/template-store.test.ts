import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TemplateFileStore } from "../src/template-files.js";
import {
  formatTemplate,
  MAX_TEMPLATE_NAME,
  MAX_TEMPLATE_TEXT,
  parseTemplate,
  validTemplateFile,
} from "../src/templates/template.js";
import { MAX_MESSAGE_TEXT } from "../src/sessions/session.js";

let root: string;
let directory: string;
let store: TemplateFileStore;
const input = { name: "Research brief", text: "  Research this.\n\nKeep the spacing.\n" };
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-templates-"));
  directory = join(root, "templates");
  store = new TemplateFileStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("lists a missing folder as empty and creates it at initialization", async () => {
  await fs.rmdir(directory);
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(root)).toEqual([]);
  await store.initialize();
  const saved = await store.save(input);
  const path = join(directory, "research-brief.md");
  expect(saved).toEqual({
    ...input,
    id: "research-brief.md",
    updatedAt: (await fs.stat(path)).mtime.toISOString(),
  });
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
  expect(renamed.id).toBe("a-new-name.md");
  const time = new Date("2026-01-01T00:00:00.000Z");
  await fs.utimes(join(directory, "a-new-name.md"), time, time);
  expect(await store.list()).toEqual([{ ...renamed, updatedAt: time.toISOString() }]);
  await store.delete(renamed.id);
  await store.delete(renamed.id);
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(directory)).toEqual([]);
});

it("queues clashing saves, preserves suffixes on edit, and avoids clashes on rename", async () => {
  const [first, second, third] = await Promise.all([
    store.save(input),
    store.save(input),
    store.save(input),
  ]);
  expect([first.id, second.id, third.id]).toEqual([
    "research-brief.md",
    "research-brief-2.md",
    "research-brief-3.md",
  ]);
  await store.delete(first.id);
  expect((await store.save({ ...input, text: "Updated" }, second.id)).id).toBe(second.id);
  const other = await store.save({ name: "Other", text: "Other text" });
  expect((await store.save(input, other.id)).id).toBe(first.id);
  expect((await store.save({ name: "Research: brief", text: "Renamed" }, second.id)).id).toBe(
    second.id,
  );
  expect(await fs.readdir(directory)).toEqual([
    "research-brief-2.md",
    "research-brief-3.md",
    "research-brief.md",
  ]);
});

it.each(['Research: #1 "quoted"', "Café 日本語", "  Padded name  "])(
  "round-trips names and preserves text: %s",
  async (name) => {
    expect(parseTemplate(formatTemplate({ ...input, name }), "fallback")).toEqual({
      ...input,
      name: name.trim(),
    });
    const saved = await store.save({ ...input, name });
    expect(saved.name).toBe(name.trim());
    expect(await store.list()).toEqual([saved]);
  },
);

it("lists hand-written Markdown and the simple unquoted header, sorted by name then id", async () => {
  await fs.writeFile(join(directory, "zebra.md"), "# Hand-written\nWhole file\n");
  await fs.writeFile(join(directory, "bom.md"), "\ufeffWhole file without its BOM");
  await fs.writeFile(join(directory, "b.md"), "---\nname: Alpha\n---\nUnquoted");
  await fs.writeFile(join(directory, "a.md"), '---\r\nname: "alpha"\r\n---\r\nWindows\r\n');
  expect((await store.list()).map(({ id, name, text }) => ({ id, name, text }))).toEqual([
    { id: "a.md", name: "alpha", text: "Windows\r\n" },
    { id: "b.md", name: "Alpha", text: "Unquoted" },
    { id: "bom.md", name: "bom", text: "Whole file without its BOM" },
    { id: "zebra.md", name: "zebra", text: "# Hand-written\nWhole file\n" },
  ]);
});

it.each(["My Notes.md", "notes_v2.md", "README.md", "foo.MD", "x".repeat(252) + ".md"])(
  "lists, updates and deletes a hand-dropped file: %s",
  async (id) => {
    await fs.writeFile(join(directory, id), "Hand-dropped text");
    const [saved] = await store.list();
    expect(saved).toMatchObject({ id, name: id.slice(0, -3), text: "Hand-dropped text" });
    const updated = await store.save(
      { name: saved.name.slice(0, MAX_TEMPLATE_NAME), text: "Edited" },
      id,
    );
    expect(await store.list()).toEqual([updated]);
    expect(updated.text).toBe("Edited");
    await store.delete(updated.id);
    expect(await fs.readdir(directory)).toEqual([]);
  },
);

it("strips a BOM before parsing the app header", async () => {
  await fs.writeFile(join(directory, "bom.MD"), "\ufeff" + formatTemplate(input));
  expect(await store.list()).toMatchObject([{ ...input, id: "bom.MD" }]);
});

it.each([
  "---\ntitle: Notes\ntags: [work]\n---\n# Markdown",
  "---\nname: Notes\ntags: [work]\n---\n# Markdown",
  '---\nname: "unclosed\n---\nText',
  "---\nname: Incomplete\nText",
  '---\nname: ""\n---\nText',
  '---\nname: "Name\\u0000"\n---\nText',
  `---\nname: "${"x".repeat(MAX_TEMPLATE_NAME + 1)}"\n---\nText`,
])("lists unknown or invalid front matter as plain text: %#", async (text) => {
  await fs.writeFile(join(directory, "My Notes.md"), text);
  expect(await store.list()).toMatchObject([{ id: "My Notes.md", name: "My Notes", text }]);
});

it("still validates the body when the app header is valid, and the whole file when it is unknown", async () => {
  await fs.writeFile(join(directory, "blank.md"), formatTemplate({ name: "Blank", text: " \n" }));
  await fs.writeFile(
    join(directory, "large.md"),
    "---\ntitle: Notes\n---\n" + "x".repeat(MAX_TEMPLATE_TEXT),
  );
  expect(await store.list()).toEqual([]);
});

it("compares existing filenames in lowercase when choosing a free filename", async () => {
  await fs.writeFile(join(directory, "Foo.md"), "Original");
  await fs.writeFile(join(directory, "FOO-2.MD"), "Second");
  const saved = await store.save({ name: "Foo", text: "New" });
  expect(saved.id).toBe("foo-3.md");
  expect(await fs.readdir(directory)).toEqual(["FOO-2.MD", "Foo.md", "foo-3.md"]);
  expect(await fs.readFile(join(directory, "Foo.md"), "utf8")).toBe("Original");
  expect(await fs.readFile(join(directory, "FOO-2.MD"), "utf8")).toBe("Second");
});

it("keeps an existing file on a case-insensitive disk", async ({ skip }) => {
  await fs.writeFile(join(directory, "Foo.md"), "Original");
  const aliases = await fs.stat(join(directory, "foo.md")).then(
    () => true,
    () => false,
  );
  if (!aliases) skip();
  const saved = await store.save({ name: "Foo", text: "New" });
  expect(saved.id).toBe("foo-2.md");
  expect(await fs.readFile(join(directory, "foo.md"), "utf8")).toBe("Original");
});

it("reuses the edited file's spelling on a case-only name change", async () => {
  await fs.writeFile(join(directory, "Foo.MD"), "Original");
  const saved = await store.save({ name: "foo", text: "Edited" }, "Foo.MD");
  expect(saved).toMatchObject({ id: "Foo.MD", name: "foo", text: "Edited" });
  expect(await fs.readdir(directory)).toEqual(["Foo.MD"]);
  expect(await store.list()).toEqual([saved]);
});

it("returns the renamed template even if removing the old file fails", async () => {
  const previous = await store.save(input);
  const remove = fs.rm;
  vi.spyOn(fs, "rm").mockImplementation((...args: Parameters<typeof fs.rm>) => {
    if (args[0] === join(directory, previous.id))
      return Promise.reject(new Error("Removal failed"));
    return remove(...args);
  });
  const saved = await store.save({ ...input, name: "Renamed" }, previous.id);
  expect(saved).toMatchObject({ ...input, name: "Renamed", id: "renamed.md" });
  expect(await store.list()).toEqual([saved, previous]);
});

it("sweeps temporary files at initialization, not on each save", async () => {
  const temporary = join(directory, ".tmp-interrupted");
  await fs.writeFile(temporary, "Interrupted write");
  const saved = await store.save(input);
  expect(await fs.readFile(temporary, "utf8")).toBe("Interrupted write");
  await store.initialize();
  expect(await fs.readdir(directory)).toEqual([saved.id]);
  expect(await store.list()).toEqual([saved]);
});

it("skips unreadable, oversized, non-regular and invalid UTF-8 files without hiding valid templates", async () => {
  const saved = await store.save(input);
  await fs.writeFile(join(directory, "unreadable.md"), "Unreadable");
  await fs.writeFile(join(directory, "oversized.md"), "x".repeat(100_000));
  await fs.writeFile(join(directory, "too-long.md"), "x".repeat(MAX_TEMPLATE_TEXT + 1));
  await fs.mkdir(join(directory, "folder.md"));
  await fs.symlink(join(directory, "missing"), join(directory, "broken-link.md"));
  await fs.symlink(join(directory, saved.id), join(directory, "linked.md"));
  await fs.writeFile(join(directory, "invalid-utf8.md"), Buffer.from([0xff]));
  await fs.writeFile(join(directory, "empty.md"), " ");
  await fs.writeFile(join(directory, ".hidden.md"), "Hidden");
  const read = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation((...args: Parameters<typeof fs.readFile>) => {
    if (args[0] === join(directory, "unreadable.md"))
      return Promise.reject(Object.assign(new Error("private"), { code: "EACCES" }));
    return read(...args);
  });
  expect(await store.list()).toEqual([saved]);
});

it("accepts the shared composer limit and the name limit", async () => {
  expect(MAX_TEMPLATE_TEXT).toBe(MAX_MESSAGE_TEXT);
  const saved = await store.save({
    name: "a".repeat(MAX_TEMPLATE_NAME),
    text: "😀".repeat(MAX_TEMPLATE_TEXT / 2),
  });
  expect(await store.list()).toEqual([saved]);
});

it.each([
  null,
  [],
  {},
  { name: "", text: "Text" },
  { name: "  ", text: "Text" },
  { name: "a".repeat(MAX_TEMPLATE_NAME + 1), text: "Text" },
  { name: "Name\n", text: "Text" },
  { name: "Name\0", text: "Text" },
  { name: "Name\u0085", text: "Text" },
  { name: "Name", text: "" },
  { name: "Name", text: "\n\t " },
  { name: "Name", text: 1 },
  { name: "Name", text: "x".repeat(MAX_TEMPLATE_TEXT + 1) },
])("rejects invalid input %# without writing a file", async (value) => {
  await expect(store.save(value)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(directory)).toEqual([]);
});

it.each([
  "",
  "../escape.md",
  "Bad",
  "a/b.md",
  "a\\b.md",
  ".hidden.md",
  "name .md",
  "name..md",
  "x".repeat(253) + ".md",
  "nul\0.md",
  "tab\t.md",
  "line\n.md",
  "delete\u007f.md",
  "control\u0085.md",
  null,
  1,
])("rejects bad ids: %j", async (id) => {
  expect(validTemplateFile(id)).toBe(false);
  await expect(store.save(input, id)).rejects.toMatchObject({ code: "invalid" });
  await expect(store.delete(id)).rejects.toMatchObject({ code: "invalid" });
});

it.each(["a.md", "My Notes.md", "notes_v2.md", "README.md", "foo.MD", "x".repeat(252) + ".md"])(
  "accepts template filename: %s",
  (id) => {
    expect(validTemplateFile(id)).toBe(true);
  },
);

it("rejects updates of missing ids without writing a file", async () => {
  await expect(store.save(input, "missing.md")).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(directory)).toEqual([]);
});

it("leaves the old file intact and cleans temporary files when a rename write fails", async () => {
  const saved = await store.save(input);
  const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("write failed"));
  await expect(store.save({ ...input, name: "Renamed" }, saved.id)).rejects.toThrow("write failed");
  expect(await store.list()).toEqual([saved]);
  expect(await fs.readdir(directory)).toEqual(["research-brief.md"]);
  rename.mockRestore();
  expect((await store.save({ ...input, name: "Renamed" }, saved.id)).id).toBe("renamed.md");
});

it.each(["file", "symlink"])("rejects an unsafe templates directory: %s", async (kind) => {
  await fs.rmdir(directory);
  if (kind === "file") await fs.writeFile(directory, "File");
  else {
    await fs.mkdir(join(root, "target"));
    await fs.symlink(join(root, "target"), directory);
  }
  await expect(store.initialize()).rejects.toMatchObject({ code: "storage" });
  await expect(store.list()).rejects.toMatchObject({ code: "storage" });
  await expect(store.save(input)).rejects.toMatchObject({ code: "storage" });
});

it("does not delete a directory or follow a symlink with a template filename", async () => {
  const saved = await store.save(input);
  await fs.mkdir(join(directory, "folder.md"));
  await fs.symlink(join(directory, saved.id), join(directory, "link.md"));
  for (const id of ["folder.md", "link.md"])
    await expect(store.delete(id)).rejects.toMatchObject({ code: "storage" });
  expect(await store.list()).toEqual([saved]);
});
