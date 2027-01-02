import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_CONTEXT_BYTES } from "../src/context-files.js";
import { contextFileStatus, readContextFiles } from "../src/context-file-reader.js";
import { S } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-context-reader-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it("escapes path headers and checks exactly the first 8 KB for binary bytes", async () => {
  const first = join(root, 'a&"<b>.md');
  const second = join(root, "zero-after-prefix");
  await fs.writeFile(first, "Text");
  const content = Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0])]);
  await fs.writeFile(second, content);
  const result = await readContextFiles([first, second]);
  expect(result.notices).toEqual([]);
  expect(result.prefix).toBe(
    `<context_file path="${join(root, "a&amp;&quot;&lt;b&gt;.md")}">\nText\n</context_file>\n\n` +
      `<context_file path="${second}">\n${content.toString("utf8")}\n</context_file>\n\n`,
  );
});

it("counts bytes read even when invalid UTF-8 expands during decoding", async () => {
  const invalidUtf8 = join(root, "invalid-utf8");
  const small = join(root, "small");
  const content = Buffer.alloc(200_000, 255);
  await fs.writeFile(invalidUtf8, content);
  await fs.writeFile(small, "x".repeat(MAX_CONTEXT_BYTES - content.length));
  const result = await readContextFiles([invalidUtf8, small]);
  expect(result.notices).toEqual([]);
  expect(result.prefix).toContain(content.toString("utf8"));
  expect(result.prefix).toContain(`<context_file path="${small}">`);
});

it("closes and skips a handle that is no longer a regular file after opening", async () => {
  const file = join(root, "changed");
  await fs.writeFile(file, "Contents");
  const directoryInfo = await fs.stat(root);
  const handle = await fs.open(file, "r");
  vi.spyOn(handle, "stat").mockResolvedValue(directoryInfo);
  const read = vi.spyOn(handle, "read");
  const close = vi.spyOn(handle, "close");
  vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
  expect(await readContextFiles([file])).toEqual({
    prefix: "",
    notices: [S.contextFiles.skippedUnreadable(file)],
  });
  expect(read).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("classifies skipped files and keeps later files that fit the raw byte cap", async () => {
  const path = (name: string) => join(root, name);
  const first = "é".repeat(150_000);
  const later = "z".repeat(212_000);
  await fs.writeFile(path("first"), first);
  await fs.writeFile(path("too-large"), "L".repeat(MAX_CONTEXT_BYTES + 1));
  await fs.writeFile(path("would-overflow"), "M".repeat(212_001));
  await fs.writeFile(path("later"), later);
  await fs.writeFile(path("last-byte"), "!");
  await fs.writeFile(path("binary"), Buffer.concat([Buffer.alloc(8191, 65), Buffer.from([0, 66])]));
  await fs.writeFile(path("unreadable"), "Private text");
  await fs.mkdir(path("directory"));
  await fs.writeFile(path("empty"), "");
  const open = fs.open.bind(fs);
  const opening = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[0] === path("unreadable"))
      throw Object.assign(new Error("private details"), { code: "EACCES" });
    return open(...args);
  });
  const result = await readContextFiles(
    [
      "missing",
      "binary",
      "directory",
      "unreadable",
      "first",
      "too-large",
      "would-overflow",
      "later",
      "last-byte",
      "empty",
    ].map(path),
  );
  const expected =
    [
      ["first", first],
      ["later", later],
      ["empty", ""],
    ]
      .map(([name, content]) => `<context_file path="${path(name)}">\n${content}\n</context_file>`)
      .join("\n\n") + "\n\n";
  expect(result.prefix).toBe(expected);
  expect(
    opening.mock.calls.some(([file]) =>
      ["directory", "missing", "too-large", "would-overflow", "last-byte"]
        .map(path)
        .includes(String(file)),
    ),
  ).toBe(false);
  const notices = [
    S.contextFiles.skippedMissing(path("missing")),
    S.contextFiles.skippedBinary(path("binary")),
    S.contextFiles.skippedUnreadable(path("directory")),
    S.contextFiles.skippedUnreadable(path("unreadable")),
    S.contextFiles.skippedLimit(path("too-large")),
    S.contextFiles.skippedLimit(path("would-overflow")),
    S.contextFiles.skippedLimit(path("last-byte")),
  ];
  expect(result.notices).toEqual(notices);
});

it("bounds the buffer and bytes read by the remaining budget plus one even if a file grows", async () => {
  const first = join(root, "first");
  const growing = join(root, "growing");
  const later = join(root, "later");
  await fs.writeFile(first, "a".repeat(MAX_CONTEXT_BYTES - 1));
  await fs.writeFile(growing, "Text that grew");
  await fs.writeFile(later, "!");
  const handle = await fs.open(growing, "r");
  const info = await handle.stat();
  info.size = 0;
  vi.spyOn(handle, "stat").mockResolvedValue(info);
  const read = vi.spyOn(handle, "read");
  const stat = fs.stat.bind(fs);
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "stat").mockImplementation((...args) =>
    args[0] === growing ? Promise.resolve(info) : stat(...args),
  );
  vi.spyOn(fs, "open").mockImplementation((...args) =>
    args[0] === growing ? Promise.resolve(handle) : open(...args),
  );
  const result = await readContextFiles([first, growing, later]);
  expect(result.notices).toEqual([S.contextFiles.skippedLimit(growing)]);
  expect(result.prefix).toContain(`<context_file path="${later}">\n!\n</context_file>`);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenNthCalledWith(1, expect.objectContaining({ length: 1 }), 0, 1, null);
  expect(read).toHaveBeenNthCalledWith(2, expect.objectContaining({ length: 2 }), 1, 1, null);
});

it.each(["stat", "open", "handle stat", "read"])(
  "moves on after five seconds when %s is stuck",
  async (stage) => {
    const stuck = join(root, "stuck");
    const later = join(root, "later");
    await fs.writeFile(stuck, "Text");
    await fs.writeFile(later, "Later");
    const handle = await fs.open(stuck, "r");
    const close = vi.spyOn(handle, "close");
    const pendingOpen = deferred<typeof handle>();
    const stat = fs.stat.bind(fs);
    const open = fs.open.bind(fs);
    const entered = deferred();
    const hang = () => {
      entered.resolve();
      return new Promise<never>(() => {});
    };
    if (stage === "stat")
      vi.spyOn(fs, "stat").mockImplementation((...args) =>
        args[0] === stuck ? hang() : stat(...args),
      );
    else
      vi.spyOn(fs, "open").mockImplementation((...args) => {
        if (args[0] !== stuck) return open(...args);
        if (stage === "open") {
          entered.resolve();
          return pendingOpen.promise;
        }
        return Promise.resolve(handle);
      });
    if (stage === "handle stat") vi.spyOn(handle, "stat").mockImplementation(hang);
    if (stage === "read") vi.spyOn(handle, "read").mockImplementation(hang);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finished = false;
    const reading = readContextFiles([stuck, later]).then((result) => {
      finished = true;
      return result;
    });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(4_900);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(await reading).toEqual({
      prefix: `<context_file path="${later}">\nLater\n</context_file>\n\n`,
      notices: [S.contextFiles.skippedUnreadable(stuck)],
    });
    if (stage === "open") {
      pendingOpen.resolve(handle);
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    } else if (stage === "stat") await handle.close();
    else expect(close).toHaveBeenCalledOnce();
  },
);

it("shares one five-second deadline across stat, open and read", async () => {
  const file = join(root, "slow");
  await fs.writeFile(file, "Text");
  const handle = await fs.open(file, "r");
  const info = await handle.stat();
  const closed = vi.spyOn(handle, "close");
  vi.useFakeTimers();
  vi.spyOn(fs, "stat").mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(info), 3_000)),
  );
  vi.spyOn(fs, "open").mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(handle), 1_000)),
  );
  vi.spyOn(handle, "read").mockImplementation(() => new Promise<never>(() => {}));
  const reading = readContextFiles([file]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await reading).toEqual({ prefix: "", notices: [S.contextFiles.skippedUnreadable(file)] });
  expect(closed).toHaveBeenCalledOnce();
});

it("stats at most eight paths at once and reports timed-out paths as unreadable", async () => {
  const paths = Array.from({ length: 10 }, (_, i) => join(root, `path-${i}`));
  const info = await fs.stat(root);
  vi.useFakeTimers();
  const stat = vi.spyOn(fs, "stat").mockImplementation(() => new Promise<never>(() => {}));
  const reading = contextFileStatus(paths);
  expect(stat).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(stat).toHaveBeenCalledTimes(8);
  stat.mockResolvedValue(info);
  await vi.advanceTimersByTimeAsync(1);
  expect(await reading).toEqual(paths.map((path) => ({ path, state: "unreadable" })));
  expect(stat.mock.calls.map(([path]) => path)).toEqual(paths);
});

it("still attempts UNC paths during a session read", async () => {
  const path = String.raw`\\server\share\file`;
  const stat = vi
    .spyOn(fs, "stat")
    .mockRejectedValue(Object.assign(new Error(), { code: "EACCES" }));
  expect(await readContextFiles([path])).toEqual({
    prefix: "",
    notices: [S.contextFiles.skippedUnreadable(path)],
  });
  expect(stat).toHaveBeenCalledExactlyOnceWith(path);
});
