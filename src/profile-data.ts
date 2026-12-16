import fs from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { missing } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import type { StorageUsage } from "./profile/profile.js";

const folders = ["sessions", "agents", "projects", "teams", "templates"] as const;
const files = ["settings.json", "profile.json"] as const;

async function stat(path: string): Promise<Stats | undefined> {
  try { return await fs.lstat(path); }
  catch (error) { if (missing(error)) return undefined; throw error; }
}

async function statInside(root: string, name: string): Promise<Stats | undefined> {
  let path = root;
  let info = await stat(path);
  for (const part of name.split("/")) {
    if (!info?.isDirectory()) return undefined;
    path = join(path, part);
    info = await stat(path);
  }
  return info;
}

async function* walk(root: string, name: string): AsyncGenerator<{ name: string; info: Stats }> {
  const info = await statInside(root, name);
  if (info?.isFile()) yield { name, info };
  else if (info?.isDirectory()) {
    for (const child of (await fs.readdir(join(root, name))).sort()) {
      yield* walk(root, `${name}/${child}`);
    }
  }
  // Symlinks, sockets and other special files are not Loom data.
}

async function* loomFiles(root: string) {
  const info = await stat(root);
  if (!info) return;
  if (!info.isDirectory()) throw new StorageError("storage");
  for (const folder of folders) {
    if ((await statInside(root, folder))?.isDirectory()) yield* walk(root, folder);
  }
  for (const name of files) {
    const info = await statInside(root, name);
    if (info?.isFile()) yield { name, info };
  }
}

export async function profileStorage(root: string): Promise<StorageUsage> {
  const usage: StorageUsage = { sessions: 0, agents: 0, projects: 0, teams: 0, templates: 0, total: 0 };
  for await (const { name, info } of loomFiles(root)) {
    usage.total += info.size;
    const folder = folders.find((folder) => name.startsWith(`${folder}/`));
    if (folder) usage[folder] += info.size;
  }
  return usage;
}

export function exportFilename(date = new Date()): string {
  const part = (value: number) => String(value).padStart(2, "0");
  return `loom-export-${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}.zip`;
}

function zip32(value: number): number {
  // Reject archives requiring ZIP64 instead of silently overflowing ZIP headers.
  if (value >= 0xffffffff) throw new StorageError("storage");
  return value;
}

export async function exportProfileData(root: string, target: string): Promise<void> {
  // Collect metadata before creating output, including when the save target is in a Loom folder.
  const entries = [];
  for await (const entry of loomFiles(root)) entries.push(entry);
  const temporary = join(dirname(target), `.tmp-loom-export-${randomUUID()}`);
  const output = await fs.open(temporary, "wx", 0o600);
  try {
    let offset = 0;
    const directory: Buffer[] = [];
    for (const { name, info } of entries) {
      if (directory.length >= 0xffff) throw new StorageError("storage");
      const filename = Buffer.from(name, "utf8");
      if (filename.length > 0xffff) throw new StorageError("storage");
      // Recheck ancestors after collecting metadata, since a session may change the tree.
      if (!(await statInside(root, name))?.isFile()) continue;
      const input = await fs.open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW);
      let content: Buffer;
      try {
        if (!(await input.stat()).isFile()) throw new StorageError("storage");
        content = await input.readFile();
      } finally { await input.close(); }
      const compressed = deflateRawSync(content);
      const checksum = crc32(content);
      const date = info.mtime;
      const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
      const day = ((Math.min(2107, Math.max(1980, date.getFullYear())) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x800, 6); // UTF-8 filenames.
      local.writeUInt16LE(8, 8); // Raw DEFLATE.
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(day, 12);
      local.writeUInt32LE(checksum, 14);
      local.writeUInt32LE(zip32(compressed.length), 18);
      local.writeUInt32LE(zip32(content.length), 22);
      local.writeUInt16LE(filename.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      local.copy(central, 6, 4, 30);
      central.writeUInt32LE(zip32(offset), 42);
      directory.push(Buffer.concat([central, filename]));
      for (const buffer of [local, filename, compressed]) await output.writeFile(buffer);
      offset = zip32(offset + local.length + filename.length + compressed.length);
    }
    const centralSize = zip32(directory.reduce((sum, buffer) => sum + buffer.length, 0));
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(directory.length, 8);
    end.writeUInt16LE(directory.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    for (const buffer of [...directory, end]) await output.writeFile(buffer);
    await output.close();
    await fs.rename(temporary, target);
  } finally {
    await output.close();
    await fs.rm(temporary, { force: true });
  }
}
