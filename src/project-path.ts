import fs from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { StorageError } from "./storage-result.js";

export const inside = (root: string, target: string) => {
  const path = relative(root, target);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
};

export const sameIdentity = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino;

/** Validate every component, including a root that might have been replaced since realpath. */
export async function walk(root: string, path: string, directory = false) {
  let target = root;
  let info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new StorageError("invalid");
  let parent = info;
  const parts = path ? path.split("/") : [];
  for (let i = 0; i < parts.length; i++) {
    parent = info;
    target = join(target, parts[i]);
    info = await fs.lstat(target);
    if (info.isSymbolicLink() || ((directory || i < parts.length - 1) ? !info.isDirectory() : !info.isFile())) {
      throw new StorageError("invalid");
    }
  }
  // Also detect replacement of an ancestor of the canonical root.
  if (await fs.realpath(target) !== target) throw new StorageError("invalid");
  return { target, info, parent };
}
