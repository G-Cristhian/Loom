import { MAX_KNOWLEDGE_BASE_FILES } from "../src/agents/knowledge-limits.js";
import fs from "node:fs/promises";
import type { Dir } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { knowledgeBaseFileType, MAX_KNOWLEDGE_BASE_ENTRIES } from "../src/agents/knowledge-base.js";
import {
  listKnowledgeBaseFiles,
  validKnowledgeBaseFolder,
  MAX_KNOWLEDGE_BASE_PATH,
} from "../src/knowledge-base-files.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-kb-files-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it.each([
  ["notes.txt", "txt"],
  ["nested/NOTES.Md", "md"],
  ["a.PDF", "pdf"],
  ["b.DoCx", "docx"],
  ["notes.doc", undefined],
  ["a.png", undefined],
  ["txt", undefined],
  ["notes.md.exe", undefined],
])("classifies the relative path %s without filesystem access", (path, type) => {
  expect(knowledgeBaseFileType(path!)).toBe(type);
});

it("accepts native absolute paths at the length boundary and rejects UNC paths", () => {
  expect(validKnowledgeBaseFolder(root)).toBe(true);
  expect(validKnowledgeBaseFolder("/" + "a".repeat(MAX_KNOWLEDGE_BASE_PATH - 1))).toBe(true);
  for (const path of [
    null,
    1,
    "",
    "relative",
    "/bad\0path",
    "/" + "a".repeat(MAX_KNOWLEDGE_BASE_PATH),
    "//host/share",
    String.raw`\\host\share`,
  ]) {
    expect(validKnowledgeBaseFolder(path)).toBe(false);
  }
});

it("lists nested supported files with sizes and types, skips hidden entries and links, and sorts paths", async () => {
  await fs.mkdir(join(root, "nested", "deep"), { recursive: true });
  await fs.mkdir(join(root, ".hidden"));
  const files = [
    "z.TXT",
    "nested/a.MD",
    "nested/deep/b.PDF",
    "c.DoCx",
    "other.doc",
    "nested/image.png",
    ".secret.md",
    ".hidden/hidden.txt",
  ];
  await Promise.all(files.map((path) => fs.writeFile(join(root, path), "é")));
  const outside = await fs.mkdtemp(join(tmpdir(), "loom-kb-outside-"));
  try {
    await fs.writeFile(join(outside, "private.txt"), "private");
    await fs.symlink(outside, join(root, "linked-folder"));
    await fs.symlink(join(outside, "private.txt"), join(root, "linked.txt"));
    await fs.symlink(join(root, "missing"), join(root, "broken.md"));
    const read = vi.spyOn(fs, "readFile"),
      open = vi.spyOn(fs, "open"),
      stat = vi.spyOn(fs, "lstat");
    expect(await listKnowledgeBaseFiles(root)).toEqual({
      status: "ok",
      files: [
        { path: "c.DoCx", size: 2, mtimeMs: expect.any(Number), type: "docx" },
        { path: "nested/a.MD", size: 2, mtimeMs: expect.any(Number), type: "md" },
        { path: "nested/deep/b.PDF", size: 2, mtimeMs: expect.any(Number), type: "pdf" },
        { path: "z.TXT", size: 2, mtimeMs: expect.any(Number), type: "txt" },
      ],
      skipped: 2,
      truncated: false,
    });
    expect(read).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(
      stat.mock.calls.every(
        ([path]) => String(path) === root || String(path).startsWith(root + "/"),
      ),
    ).toBe(true);
    expect(
      stat.mock.calls.some(
        ([path]) => String(path).includes(".hidden") || String(path).includes(".secret"),
      ),
    ).toBe(false);
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
});

it("returns an empty listing for an empty directory", async () => {
  expect(await listKnowledgeBaseFiles(root)).toEqual({
    status: "ok",
    files: [],
    skipped: 0,
    truncated: false,
  });
});

it("returns missing for a missing folder, regular file, non-directory parent and symlink root", async () => {
  const file = join(root, "file.txt"),
    link = join(root, "link");
  await fs.writeFile(file, "text");
  await fs.symlink(root, link);
  for (const path of [join(root, "absent"), file, join(file, "child"), link, link + "/"]) {
    expect(await listKnowledgeBaseFiles(path)).toEqual({ status: "missing" });
  }
});

it("skips unreadable subfolders and entries but reports root listing failures for Retry", async () => {
  const denied = join(root, "denied"),
    inaccessible = join(root, "inaccessible.md");
  await fs.mkdir(denied);
  await fs.writeFile(join(denied, "secret.txt"), "text");
  await fs.writeFile(inaccessible, "text");
  await fs.writeFile(join(root, "readable.txt"), "yes");
  const originalOpen = fs.opendir.bind(fs),
    originalStat = fs.lstat.bind(fs);
  vi.spyOn(fs, "opendir").mockImplementation((...args) =>
    args[0] === denied
      ? Promise.reject(Object.assign(new Error(), { code: "EACCES" }))
      : originalOpen(...args),
  );
  vi.spyOn(fs, "lstat").mockImplementation((...args) =>
    args[0] === inaccessible
      ? Promise.reject(Object.assign(new Error(), { code: "EACCES" }))
      : originalStat(...args),
  );
  expect(await listKnowledgeBaseFiles(root)).toEqual({
    status: "ok",
    files: [{ path: "readable.txt", size: 3, mtimeMs: expect.any(Number), type: "txt" }],
    skipped: 0,
    truncated: false,
  });
  vi.mocked(fs.opendir).mockRejectedValueOnce(Object.assign(new Error(), { code: "EACCES" }));
  await expect(listKnowledgeBaseFiles(root)).rejects.toMatchObject({ code: "EACCES" });
});

it.each([MAX_KNOWLEDGE_BASE_FILES, MAX_KNOWLEDGE_BASE_FILES + 1])(
  "lists %i supported files with truncation only for an extra file and closes streams",
  async (count) => {
    const paths = Array.from({ length: count }, (_, i) => `${i}.txt`);
    await Promise.all(paths.map((path) => fs.writeFile(join(root, path), "")));
    await fs.writeFile(join(root, "unsupported.png"), "");
    await fs.writeFile(join(root, ".hidden.md"), "");
    await fs.mkdir(join(root, "empty"));
    const original = fs.opendir.bind(fs);
    const directories: Dir[] = [];
    vi.spyOn(fs, "opendir").mockImplementation(async (...args) => {
      const dir = await original(...args);
      directories.push(dir);
      return dir;
    });
    const result = await listKnowledgeBaseFiles(root);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("Listing failed");
    expect(result.files).toHaveLength(MAX_KNOWLEDGE_BASE_FILES);
    expect(result.truncated).toBe(count > MAX_KNOWLEDGE_BASE_FILES);
    expect(result.files.map((file) => file.path)).toEqual(
      paths.sort().slice(0, MAX_KNOWLEDGE_BASE_FILES),
    );
    expect(result.skipped).toBe(1);
    for (const directory of directories)
      await expect(directory.read()).rejects.toMatchObject({ code: "ERR_DIR_CLOSED" });
  },
);

it("visits sorted sibling subfolders and keeps the first 500 paths when the later folder is large", async () => {
  await fs.mkdir(join(root, "z"));
  await fs.mkdir(join(root, "Upper", "deep"), { recursive: true });
  await fs.mkdir(join(root, "alpha"));
  const paths = [
    "zz.txt",
    "Upper/first.md",
    "Upper/deep/note.md",
    "alpha/note.md",
    ...Array.from({ length: MAX_KNOWLEDGE_BASE_FILES + 1 }, (_, i) => `z/${i}.txt`),
  ];
  await Promise.all(paths.map((path) => fs.writeFile(join(root, path), "")));
  const open = vi.spyOn(fs, "opendir");
  const result = await listKnowledgeBaseFiles(root);
  expect(result.status).toBe("ok");
  if (result.status !== "ok") throw new Error("Listing failed");
  expect(result.files.map((file) => file.path)).toEqual(
    paths.sort().slice(0, MAX_KNOWLEDGE_BASE_FILES),
  );
  expect(result.truncated).toBe(true);
  expect(open.mock.calls.map(([path]) => path)).toEqual([
    root,
    join(root, "Upper"),
    join(root, "Upper", "deep"),
    join(root, "alpha"),
    join(root, "z"),
  ]);
});

it.each([
  MAX_KNOWLEDGE_BASE_ENTRIES,
  MAX_KNOWLEDGE_BASE_ENTRIES + 1,
  MAX_KNOWLEDGE_BASE_ENTRIES + 10,
])(
  "bounds %i entries, including hidden names, and looks ahead only once for truncation",
  async (count) => {
    let visited = 0,
      closed = false;
    const stream = {
      async *[Symbol.asyncIterator]() {
        try {
          for (let i = 0; i < count; i++) {
            visited++;
            yield { name: `.hidden-${i}` };
          }
        } finally {
          closed = true;
        }
      },
    } as unknown as Dir;
    vi.spyOn(fs, "opendir").mockResolvedValueOnce(stream);
    expect(await listKnowledgeBaseFiles(root)).toEqual({
      status: "ok",
      files: [],
      skipped: 0,
      truncated: count > MAX_KNOWLEDGE_BASE_ENTRIES,
    });
    expect(visited).toBe(Math.min(count, MAX_KNOWLEDGE_BASE_ENTRIES + 1));
    expect(closed).toBe(true);
  },
);

it.each([false, true])(
  "checks pending subfolders for an extra entry at the visit cap: %s",
  async (extra) => {
    await fs.mkdir(join(root, "nested"));
    if (extra) await fs.writeFile(join(root, "nested", "note.md"), "");
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield { name: "nested" };
        for (let i = 1; i < MAX_KNOWLEDGE_BASE_ENTRIES; i++) yield { name: `.hidden-${i}` };
      },
    } as unknown as Dir;
    vi.spyOn(fs, "opendir").mockResolvedValueOnce(stream);
    expect(await listKnowledgeBaseFiles(root)).toEqual({
      status: "ok",
      files: [],
      skipped: 0,
      truncated: extra,
    });
  },
);

it("rejects an arbitrary relative or network path before touching the filesystem", async () => {
  const stat = vi.spyOn(fs, "lstat");
  for (const folder of ["relative", "//host/share", String.raw`\\host\share`]) {
    await expect(listKnowledgeBaseFiles(folder)).rejects.toMatchObject({ code: "invalid" });
  }
  expect(stat).not.toHaveBeenCalled();
});
