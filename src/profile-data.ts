import fs, { type FileHandle } from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { crc32, deflateRaw } from "node:zlib";
import { lstatIfPresent, missing, TEMP_PREFIX } from "./safe-directory.js";
import { StorageError } from "./storage-result.js";
import type { StorageUsage } from "./profile/profile.js";

const folders = ["sessions", "agents", "projects", "teams", "templates", "schedules"] as const;
const files = ["settings.json", "profile.json", "scheduler.json"] as const;
const deflate = promisify(deflateRaw);

async function statInside(root: string, name: string): Promise<Stats | undefined> {
  let path = root;
  let info = await lstatIfPresent(path);
  for (const part of name.split("/")) {
    if (!info?.isDirectory()) return undefined;
    path = join(path, part);
    info = await lstatIfPresent(path);
  }
  return info;
}

async function* walk(root: string, name: string, info: Stats | undefined): AsyncGenerator<{ name: string; info: Stats }> {
  if (info?.isFile()) yield { name, info };
  else if (info?.isDirectory()) {
    let children: string[];
    try { children = await fs.readdir(join(root, name)); }
    catch (error) { if (missing(error)) return; throw error; }
    for (const child of children.sort()) {
      if (child.startsWith(TEMP_PREFIX)) continue;
      const childName = `${name}/${child}`;
      yield* walk(root, childName, await lstatIfPresent(join(root, childName)));
    }
  }
  // Symlinks, sockets and other special files are not Loom data.
}

async function* loomFiles(root: string) {
  const info = await lstatIfPresent(root);
  if (!info) return;
  if (!info.isDirectory()) throw new StorageError("storage");
  for (const folder of folders) {
    const info = await lstatIfPresent(join(root, folder));
    if (info?.isDirectory()) yield* walk(root, folder, info);
  }
  for (const name of files) {
    const info = await lstatIfPresent(join(root, name));
    if (info?.isFile()) yield { name, info };
  }
}

export async function profileStorage(root: string): Promise<StorageUsage> {
  const usage: StorageUsage = { sessions: 0, agents: 0, projects: 0, teams: 0, templates: 0, schedules: 0, total: 0 };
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

function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function localHeader(filename: Buffer, content: Buffer, compressed: Buffer, date: Date): Buffer {
  const { time, day } = dosDateTime(date);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x800, 6); // UTF-8 filenames.
  header.writeUInt16LE(8, 8); // Raw DEFLATE.
  header.writeUInt16LE(time, 10);
  header.writeUInt16LE(day, 12);
  header.writeUInt32LE(crc32(content), 14);
  header.writeUInt32LE(zip32(compressed.length), 18);
  header.writeUInt32LE(zip32(content.length), 22);
  header.writeUInt16LE(filename.length, 26);
  return header;
}

function endRecord(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

async function writeBuffers(output: FileHandle, buffers: Buffer[]): Promise<void> {
  let pending = buffers.filter((buffer) => buffer.length > 0);
  while (pending.length) {
    let { bytesWritten } = await output.writev(pending);
    if (!bytesWritten) throw new StorageError("storage");
    let index = 0;
    while (index < pending.length && bytesWritten >= pending[index].length) {
      bytesWritten -= pending[index++].length;
    }
    pending = pending.slice(index);
    if (pending.length) pending[0] = pending[0].subarray(bytesWritten);
  }
}

export async function exportProfileData(root: string, target: string): Promise<void> {
  root = resolve(root);
  target = resolve(target);
  const destination = relative(root, target);
  if (!destination || (destination !== ".." && !destination.startsWith(`..${sep}`) && !isAbsolute(destination))) {
    throw new StorageError("storage");
  }
  const entries = [];
  for await (const entry of loomFiles(root)) entries.push(entry);
  const temporary = join(dirname(target), `${TEMP_PREFIX}loom-export-${randomUUID()}`);
  const output = await fs.open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    try {
      let offset = 0;
      const directory: Buffer[] = [];
      for (const { name, info } of entries) {
        if (directory.length >= 0xffff) throw new StorageError("storage");
        const filename = Buffer.from(name, "utf8");
        if (filename.length > 0xffff) throw new StorageError("storage");
        // Recheck ancestors after collecting metadata, since a session may change the tree.
        if (!(await statInside(root, name))?.isFile()) continue;
        const input = await fs.open(join(root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let content: Buffer;
        try {
          if (!(await input.stat()).isFile()) throw new StorageError("storage");
          content = await input.readFile();
        } finally { await input.close(); }
        const compressed = await deflate(content);
        const local = localHeader(filename, content, compressed, info.mtime);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        local.copy(central, 6, 4, 30);
        central.writeUInt32LE(zip32(offset), 42);
        directory.push(Buffer.concat([central, filename]));
        await writeBuffers(output, [local, filename, compressed]);
        offset = zip32(offset + local.length + filename.length + compressed.length);
      }
      const centralSize = zip32(directory.reduce((sum, buffer) => sum + buffer.length, 0));
      await writeBuffers(output, [...directory, endRecord(directory.length, centralSize, offset)]);
    } finally { await output.close(); }
    await fs.rename(temporary, target);
    renamed = true;
  } finally {
    if (!renamed) await fs.rm(temporary, { force: true });
  }
}
