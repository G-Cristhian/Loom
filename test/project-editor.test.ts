import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectEditorStore } from "../src/project-editor.js";
import { MAX_EDITOR_BYTES, MAX_EDITOR_ENTRIES } from "../src/projects/editor.js";
import type { SavedProject } from "../src/projects/project.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
let project: SavedProject;
let store: ProjectEditorStore;
const digest = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-editor-"));
  project = {
    id: "app",
    type: "code",
    name: "App",
    localPath: root,
    agents: [],
    contextFiles: [],
    additionalContext: "",
    createdAt: "2026-01-01",
  };
  store = new ProjectEditorStore({ list: async () => [project] });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("lists one level, directories first, with case-insensitive names, dotfiles and pinned files", async () => {
  await fs.mkdir(join(root, "Zulu"));
  await fs.mkdir(join(root, "alpha"));
  await fs.writeFile(join(root, "alpha", "nested.txt"), "nested");
  for (const name of ["Z.txt", "b.txt", "A.txt", ".hidden"])
    await fs.writeFile(join(root, name), "text");
  project.contextFiles = [join(root, "b.txt"), join(root, "alpha")];
  expect(await store.list("app", "")).toEqual({
    kind: "directory",
    name: root.split("/").at(-1),
    truncated: false,
    entries: [
      { name: "alpha", kind: "dir", pinned: false },
      { name: "Zulu", kind: "dir", pinned: false },
      { name: ".hidden", kind: "file", pinned: false },
      { name: "A.txt", kind: "file", pinned: false },
      { name: "b.txt", kind: "file", pinned: true },
      { name: "Z.txt", kind: "file", pinned: false },
    ],
  });
  expect(await store.list("app", "alpha")).toMatchObject({ entries: [{ name: "nested.txt" }] });
});

it("skips symlinks and refuses a symlinked ancestor for every operation", async () => {
  await fs.mkdir(join(root, "dir"));
  await fs.writeFile(join(root, "dir", "file"), "text");
  await fs.symlink(join(root, "dir"), join(root, "link"));
  await fs.symlink(join(root, "dir", "file"), join(root, "file-link"));
  expect(await store.list("app", "")).toMatchObject({ entries: [{ name: "dir" }] });
  await expect(store.list("app", "link")).rejects.toMatchObject({ code: "invalid" });
  await expect(store.read("app", "link/file")).rejects.toMatchObject({ code: "invalid" });
  expect(await store.write("app", "link/file", "edit", digest("text"))).toEqual({
    kind: "notEditable",
  });
  expect(await fs.readFile(join(root, "dir", "file"), "utf8")).toBe("text");
});

it("omits special files and refuses to open or overwrite them", async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(join(root, "socket"), resolve);
  });
  try {
    expect(await store.list("app", "")).toMatchObject({ entries: [] });
    await expect(store.read("app", "socket")).rejects.toMatchObject({ code: "invalid" });
    expect(await store.write("app", "socket", "edit", digest("text"), true)).toEqual({
      kind: "notEditable",
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("refuses a target replaced by a symlink immediately before open", async () => {
  await fs.writeFile(join(root, "file"), "text");
  await fs.writeFile(join(root, "target"), "other");
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
    await fs.unlink(join(root, "file"));
    await fs.symlink(join(root, "target"), join(root, "file"));
    return open(...args);
  });
  await expect(store.read("app", "file")).rejects.toThrow();
  expect(await fs.readFile(join(root, "target"), "utf8")).toBe("other");
});

it("rejects a non-directory ancestor", async () => {
  await fs.writeFile(join(root, "file"), "text");
  await expect(store.list("app", "file/child")).rejects.toMatchObject({ code: "invalid" });
  await expect(store.read("app", "file/child")).rejects.toMatchObject({ code: "invalid" });
});

it.each([
  "..",
  "../file",
  "dir/../file",
  "./file",
  "/file",
  "dir//file",
  "dir/",
  "C:/file",
  "C:file",
  "//server/share",
  "\\\\server\\share",
  "dir\\file",
  "file\0",
  "a".repeat(4097),
  12,
  null,
])("rejects an invalid relative path %j", async (path) => {
  await expect(store.list("app", path)).rejects.toMatchObject({ code: "invalid" });
  await expect(store.read("app", path)).rejects.toMatchObject({ code: "invalid" });
  await expect(store.write("app", path, "edit", digest("text"))).rejects.toMatchObject({
    code: "invalid",
  });
});
it("allows the empty path only for a root listing and validates project IDs", async () => {
  await expect(store.read("app", "")).rejects.toMatchObject({ code: "invalid" });
  await expect(store.write("app", "", "edit", digest("text"))).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.list("../app", "")).rejects.toMatchObject({ code: "invalid" });
});

it.each(["missing", "file", "relative", "empty", "unknown"])(
  "returns unavailable for a %s root",
  async (kind) => {
    if (kind === "missing") project.localPath = join(root, "missing");
    if (kind === "file") {
      project.localPath = join(root, "file");
      await fs.writeFile(project.localPath, "text");
    }
    if (kind === "relative") project.localPath = "relative";
    if (kind === "empty") project.localPath = "";
    const id = kind === "unknown" ? "unknown" : "app";
    expect(await store.list(id, "")).toEqual({ kind: "unavailable" });
    expect(await store.read(id, "file")).toEqual({ kind: "unavailable" });
    expect(await store.write(id, "file", "edit", digest("text"))).toEqual({ kind: "unavailable" });
  },
);
it("canonicalizes the configured root before resolving relative paths", async () => {
  const actual = join(root, "actual");
  await fs.mkdir(actual);
  await fs.symlink(actual, join(root, "alias"));
  project.localPath = join(root, "alias");
  await fs.writeFile(join(actual, "file"), "text");
  expect(await store.read("app", "file")).toEqual({
    kind: "text",
    writable: true,
    content: "text",
    version: digest("text"),
  });
});
it("caps directory entries and reports truncation only past the cap", async () => {
  for (let start = 0; start < MAX_EDITOR_ENTRIES; start += 100) {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => fs.writeFile(join(root, `file-${start + i}`), "")),
    );
  }
  const exact = await store.list("app", "");
  expect(exact).toMatchObject({ truncated: false });
  if (exact.kind !== "directory") throw new Error("Expected directory");
  expect(exact.entries).toHaveLength(MAX_EDITOR_ENTRIES);
  await fs.writeFile(join(root, "extra"), "");
  const capped = await store.list("app", "");
  expect(capped).toMatchObject({ truncated: true });
  if (capped.kind !== "directory") throw new Error("Expected directory");
  expect(capped.entries).toHaveLength(MAX_EDITOR_ENTRIES);
});
it.each(["hello\nworld", "", "\ufeffhello", "café 🌲"])(
  "reads UTF-8 text and hashes raw bytes: %j",
  async (content) => {
    await fs.writeFile(join(root, "file"), content);
    expect(await store.read("app", "file")).toEqual({
      kind: "text",
      writable: true,
      content: content.replace(/^\ufeff/, ""),
      version: digest(content),
    });
  },
);
it.each([Buffer.from("text\0binary"), Buffer.from([0xc3, 0x28]), Buffer.from([0xff])])(
  "detects binary bytes %j",
  async (bytes) => {
    await fs.writeFile(join(root, "file"), bytes);
    expect(await store.read("app", "file")).toEqual({ kind: "binary" });
  },
);
it("does not open a file over 2 MB and accepts text at exactly the limit", async () => {
  await fs.writeFile(join(root, "file"), "a".repeat(MAX_EDITOR_BYTES + 1));
  const open = vi.spyOn(fs, "open");
  expect(await store.read("app", "file")).toEqual({ kind: "tooLarge" });
  expect(open).not.toHaveBeenCalled();
  await fs.truncate(join(root, "file"), MAX_EDITOR_BYTES);
  expect(await store.read("app", "file")).toMatchObject({
    kind: "text",
    version: digest("a".repeat(MAX_EDITOR_BYTES)),
  });
});
it("checks the opened handle's type before reading", async () => {
  await fs.writeFile(join(root, "file"), "text");
  const open = fs.open.bind(fs);
  const read = vi.fn();
  const close = vi.fn(async () => {});
  vi.spyOn(fs, "open").mockImplementationOnce(
    async () =>
      ({ stat: async () => ({ isFile: () => false }), read, close }) as unknown as Awaited<
        ReturnType<typeof open>
      >,
  );
  await expect(store.read("app", "file")).rejects.toMatchObject({ code: "invalid" });
  expect(read).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("saves atomically while preserving mode and BOM, returning the new raw hash", async () => {
  const path = join(root, "file");
  await fs.writeFile(path, "\ufeffold", { mode: 0o751 });
  const rename = vi.spyOn(fs, "rename");
  expect(await store.write("app", "file", "new", digest("\ufeffold"))).toEqual({
    ok: true,
    version: digest("\ufeffnew"),
  });
  expect(await fs.readFile(path, "utf8")).toBe("\ufeffnew");
  expect((await fs.stat(path)).mode & 0o777).toBe(0o751);
  expect(rename).toHaveBeenCalledWith(expect.stringMatching(/\.loom-tmp-[a-f0-9-]+$/), path);
  expect(await fs.readdir(root)).toEqual(["file"]);
});
it("returns a conflict without changing disk, and supports an explicit force overwrite", async () => {
  await fs.writeFile(join(root, "file"), "external");
  expect(await store.write("app", "file", "mine", digest("original"))).toEqual({
    conflict: true,
    version: digest("external"),
  });
  expect(await fs.readFile(join(root, "file"), "utf8")).toBe("external");
  expect(await store.write("app", "file", "mine", digest("original"), true)).toEqual({
    ok: true,
    version: digest("mine"),
  });
  expect(await fs.readFile(join(root, "file"), "utf8")).toBe("mine");
});
it("removes a staged temp file when rename fails and permits the next queued save", async () => {
  await fs.writeFile(join(root, "file"), "old");
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("fixture failure"));
  await expect(store.write("app", "file", "new", digest("old"))).rejects.toThrow("fixture failure");
  expect(await fs.readdir(root)).toEqual(["file"]);
  expect(await fs.readFile(join(root, "file"), "utf8")).toBe("old");
  expect(await store.write("app", "file", "retry", digest("old"))).toEqual({
    ok: true,
    version: digest("retry"),
  });
});
it.each(["binary", "invalidUtf8", "tooLarge", "missing", "symlink", "directory"])(
  "refuses %s write targets even with force",
  async (kind) => {
    const path = join(root, "file");
    if (kind === "binary") await fs.writeFile(path, "\0");
    if (kind === "invalidUtf8") await fs.writeFile(path, Buffer.from([0xff]));
    if (kind === "tooLarge") await fs.writeFile(path, "x".repeat(MAX_EDITOR_BYTES + 1));
    if (kind === "symlink") {
      await fs.writeFile(join(root, "target"), "text");
      await fs.symlink(join(root, "target"), path);
    }
    if (kind === "directory") await fs.mkdir(path);
    expect(await store.write("app", "file", "new", digest("old"), true)).toEqual({
      kind: "notEditable",
    });
    expect((await fs.readdir(root)).some((name) => name.startsWith(".loom-tmp-"))).toBe(false);
  },
);
it.each([
  [12, digest("old"), false],
  ["new", "invalid", false],
  ["new", digest("old"), "yes"],
  ["\0", digest("old"), false],
  ["a".repeat(MAX_EDITOR_BYTES + 1), digest("old"), false],
])("validates write arguments %#", async (...args) => {
  await expect(
    store.write("app", "file", ...(args as [unknown, unknown, unknown])),
  ).rejects.toMatchObject({ code: "invalid" });
});
it("includes a preserved BOM in the new size limit", async () => {
  await fs.writeFile(join(root, "file"), "\ufeffold");
  await expect(
    store.write("app", "file", "x".repeat(MAX_EDITOR_BYTES), digest("\ufeffold")),
  ).rejects.toMatchObject({ code: "invalid" });
});
it("serializes concurrent writes to the same file", async () => {
  await fs.writeFile(join(root, "file"), "old");
  const entered = deferred();
  const release = deferred();
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return rename(...args);
  });
  const first = store.write("app", "file", "first", digest("old"));
  await entered.promise;
  const second = store.write("app", "file", "second", digest("old"));
  release.resolve();
  expect(await first).toEqual({ ok: true, version: digest("first") });
  expect(await second).toEqual({ conflict: true, version: digest("first") });
  expect(await fs.readFile(join(root, "file"), "utf8")).toBe("first");
});
it("detects an external edit while the temp file is being staged and removes it", async () => {
  await fs.writeFile(join(root, "file"), "old");
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).includes(".loom-tmp-")) {
      const write = handle.writeFile.bind(handle);
      vi.spyOn(handle, "writeFile").mockImplementation(async (...input) => {
        await write(...input);
        await fs.writeFile(join(root, "file"), "external");
      });
    }
    return handle;
  });
  expect(await store.write("app", "file", "mine", digest("old"))).toEqual({
    conflict: true,
    version: digest("external"),
  });
  expect(await fs.readdir(root)).toEqual(["file"]);
});

it("pins resolved context paths when the configured root is a symlink and skips missing pins", async () => {
  const actual = join(root, "actual");
  await fs.mkdir(actual);
  const alias = join(root, "alias");
  await fs.symlink(actual, alias);
  await fs.writeFile(join(actual, "file"), "text");
  project.localPath = alias;
  project.contextFiles = [join(alias, "file"), join(alias, "missing")];
  expect(await store.list("app", "")).toMatchObject({
    entries: [{ name: "file", kind: "file", pinned: true }],
  });
});

it.each(["deleted", "tooLarge", "binary", "invalidUtf8", "directory"])(
  "returns notEditable when an open file becomes %s, including forced saves",
  async (kind) => {
    const path = join(root, "file");
    await fs.writeFile(path, "old");
    const opened = await store.read("app", "file");
    if (opened.kind !== "text") throw new Error("Expected text");
    if (kind === "deleted" || kind === "directory") await fs.unlink(path);
    if (kind === "directory") await fs.mkdir(path);
    if (kind === "tooLarge") await fs.writeFile(path, "x".repeat(MAX_EDITOR_BYTES + 1));
    if (kind === "binary") await fs.writeFile(path, "binary\0");
    if (kind === "invalidUtf8") await fs.writeFile(path, Buffer.from([0xff]));
    for (const force of [false, true]) {
      expect(await store.write("app", "file", "mine", opened.version, force)).toEqual({
        kind: "notEditable",
      });
    }
    if (kind === "deleted") await expect(fs.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    else if (kind === "directory") expect((await fs.stat(path)).isDirectory()).toBe(true);
    else
      expect(await store.read("app", "file")).toEqual({
        kind: kind === "invalidUtf8" ? "binary" : kind,
      });
    expect((await fs.readdir(root)).some((name) => name.startsWith(".loom-tmp-"))).toBe(false);
  },
);

it("opens a 0444 file as read-only and refuses to replace it or change its mode", async () => {
  const path = join(root, "file");
  await fs.writeFile(path, "original", { mode: 0o444 });
  expect(await store.read("app", "file")).toEqual({
    kind: "text",
    content: "original",
    version: digest("original"),
    writable: false,
  });
  expect(await store.write("app", "file", "mine", digest("original"), true)).toEqual({
    kind: "notEditable",
  });
  expect(await fs.readFile(path, "utf8")).toBe("original");
  expect((await fs.stat(path)).mode & 0o777).toBe(0o444);
  expect(await fs.readdir(root)).toEqual(["file"]);
});

it("refuses a file made read-only during staging and removes the staged file", async () => {
  const path = join(root, "file");
  await fs.writeFile(path, "original");
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).includes(".loom-tmp-")) await fs.chmod(path, 0o444);
    return handle;
  });
  expect(await store.write("app", "file", "mine", digest("original"))).toEqual({
    kind: "notEditable",
  });
  expect(await fs.readFile(path, "utf8")).toBe("original");
  expect((await fs.stat(path)).mode & 0o777).toBe(0o444);
  expect(await fs.readdir(root)).toEqual(["file"]);
});

it.each(["dev", "ino"] as const)(
  "checks the parent %s immediately before rename and aborts without a conflict",
  async (field) => {
    const dir = join(root, "dir");
    await fs.mkdir(dir);
    await fs.writeFile(join(dir, "file"), "old");
    const access = fs.access.bind(fs);
    const lstat = fs.lstat.bind(fs);
    let accessCount = 0;
    vi.spyOn(fs, "access").mockImplementation(async (...args) => {
      await access(...args);
      accessCount++;
    });
    vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
      const info = await lstat(...args);
      if (args[0] === dir && accessCount === 2)
        Object.assign(info, { [field]: Number(info[field]) + 1 });
      return info;
    });
    const rename = vi.spyOn(fs, "rename");
    expect(await store.write("app", "dir/file", "mine", digest("old"))).toEqual({
      kind: "notEditable",
    });
    expect(rename).not.toHaveBeenCalled();
    expect(await fs.readFile(join(dir, "file"), "utf8")).toBe("old");
    expect(await fs.readdir(dir)).toEqual(["file"]);
  },
);

it.skipIf(process.platform === "win32")(
  "refuses a FIFO substituted just before open without waiting for a writer",
  async () => {
    const path = join(root, "file");
    await fs.writeFile(path, "old");
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      await fs.unlink(path);
      execFileSync("mkfifo", [path]);
      return open(...args);
    });
    expect(await store.write("app", "file", "mine", digest("old"))).toEqual({
      kind: "notEditable",
    });
    expect((await fs.lstat(path)).isFIFO()).toBe(true);
  },
);

it("reads small files into a buffer sized from the opened handle", async () => {
  const path = join(root, "file");
  await fs.writeFile(path, "hello");
  const handle = await fs.open(path, "r");
  const read = vi.spyOn(handle, "read");
  vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
  expect(await store.read("app", "file")).toMatchObject({ kind: "text", content: "hello" });
  expect(read.mock.calls.every(([buffer]) => buffer?.length === 6)).toBe(true);
});

it("bounds a growing file to the byte limit plus one after an initially small stat", async () => {
  const path = join(root, "file");
  await fs.writeFile(path, "x");
  const handle = await fs.open(path, "r");
  const info = await handle.stat();
  vi.spyOn(handle, "stat").mockImplementationOnce(async () => {
    await fs.writeFile(path, "x".repeat(MAX_EDITOR_BYTES + 100));
    return info;
  });
  const read = vi.spyOn(handle, "read");
  vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
  expect(await store.read("app", "file")).toEqual({ kind: "tooLarge" });
  expect(read.mock.calls[0][0]!.length).toBe(2);
  expect(read.mock.calls.at(-1)![0]!.length).toBe(MAX_EDITOR_BYTES + 1);
  const results = await Promise.all(read.mock.results.map((result) => result.value));
  expect(results.reduce((total, result) => total + result.bytesRead, 0)).toBe(MAX_EDITOR_BYTES + 1);
});
