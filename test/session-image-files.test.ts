import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sweepSessionTempDirectories } from "../src/session-image-files.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-image-sweep-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
it("sweeps leftover image, guardrail and Claude scratch folders at startup without following links", async () => {
  const unrelated = join(root, "other-folder");
  await fs.mkdir(unrelated);
  await fs.writeFile(join(unrelated, "keep"), "fixture");
  for (const prefix of ["loom-images-", "loom-claude-", "loom-guard-"]) {
    const abandoned = join(root, prefix + "abandoned");
    await fs.mkdir(abandoned);
    await fs.writeFile(join(abandoned, "scratch"), "fixture");
    await fs.symlink(unrelated, join(root, prefix + "link"));
    await fs.writeFile(join(root, prefix + "file"), "fixture");
  }
  await sweepSessionTempDirectories(root);
  expect((await fs.readdir(root)).sort()).toEqual([
    "loom-claude-file",
    "loom-claude-link",
    "loom-guard-file",
    "loom-guard-link",
    "loom-images-file",
    "loom-images-link",
    "other-folder",
  ]);
  expect(await fs.readFile(join(unrelated, "keep"), "utf8")).toBe("fixture");
});
it("continues sweeping other folders if one removal fails", async () => {
  const failed = join(root, "loom-images-failed");
  const removed = join(root, "loom-claude-removed");
  await fs.mkdir(failed);
  await fs.mkdir(removed);
  const rm = fs.rm.bind(fs);
  const remove = vi.spyOn(fs, "rm").mockImplementation(async (path, options) => {
    if (path === failed) throw new Error("fixture cleanup failure");
    return rm(path, options);
  });
  await expect(sweepSessionTempDirectories(root)).resolves.toBeUndefined();
  expect(remove).toHaveBeenCalledWith(failed, { recursive: true, force: true, maxRetries: 3 });
  expect(await fs.readdir(root)).toEqual(["loom-images-failed"]);
});
it("ignores a failure to list the temp directory", async () => {
  vi.spyOn(fs, "readdir").mockRejectedValueOnce(new Error("fixture read failure"));
  await expect(sweepSessionTempDirectories(root)).resolves.toBeUndefined();
});
