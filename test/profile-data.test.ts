import fs from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { crc32, inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportFilename, exportProfileData, profileStorage } from "../src/profile-data.js";
import { ProfileFileStore } from "../src/profile-files.js";
import { ipcFixture } from "./agent-fixtures.js";
import { S } from "../src/strings.js";

let root: string;
let data: string;
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-export-")); data = join(root, "data"); await fs.mkdir(data); });
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); await fs.rm(root, { recursive: true, force: true }); });

async function put(name: string, content: string | Buffer) {
  const path = join(data, name); await fs.mkdir(dirname(path), { recursive: true }); await fs.writeFile(path, content);
}
async function fixture() {
  const entries: Record<string, Buffer> = {
    "agents/ada/agent.json": Buffer.from('{"contextFiles":["/private/notes.txt"]}'),
    "agents/ada/memory/config.json": Buffer.from("{}"),
    "projects/app/project.json": Buffer.from('{"localPath":"/private/project"}'),
    "teams/builders/team.json": Buffer.from("team"),
    "sessions/one/session.json": Buffer.from("conversation"),
    "templates/Résumé.md": Buffer.from("Research this."),
    "templates/empty.md": Buffer.alloc(0),
    "templates/binary.md": Buffer.from([0, 255, 128, 42]),
    "settings.json": Buffer.from('{"theme":"dark"}'),
    "profile.json": Buffer.from('{"displayName":"Ada"}'),
  };
  for (const [name, content] of Object.entries(entries)) await put(name, content);
  for (const name of ["Cache/item", "Cookies", "Local Storage/item", "session-workspace/private", "other/notes.txt"])
    await put(name, "not Loom data");
  const outside = join(root, "outside"); await fs.mkdir(outside); await fs.writeFile(join(outside, "secret"), "excluded");
  await fs.symlink(outside, join(data, "agents", "linked-folder"));
  await fs.symlink(join(outside, "secret"), join(data, "templates", "linked-file.md"));
  await fs.symlink(join(outside, "missing"), join(data, "templates", "broken.md"));
  return entries;
}

// Parse both directory and local records independently of the export implementation.
function unzip(zip: Buffer): Record<string, Buffer> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  expect(zip.readUInt16LE(end + 4)).toBe(0); expect(zip.readUInt16LE(end + 6)).toBe(0);
  expect(zip.readUInt16LE(end + 8)).toBe(zip.readUInt16LE(end + 10));
  let cursor = zip.readUInt32LE(end + 16);
  expect(cursor + zip.readUInt32LE(end + 12)).toBe(end);
  const entries: Record<string, Buffer> = {};
  for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
    expect(zip.readUInt32LE(cursor)).toBe(0x02014b50);
    expect(zip.readUInt16LE(cursor + 8)).toBe(0x800);
    expect(zip.readUInt16LE(cursor + 10)).toBe(8);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    expect(name).not.toMatch(/\\|^\//); expect(name.split("/")).not.toContain("..");
    expect(entries).not.toHaveProperty(name);
    const local = zip.readUInt32LE(cursor + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    expect(zip.readUInt16LE(local + 6)).toBe(0x800);
    expect(zip.readUInt16LE(local + 8)).toBe(8);
    expect(zip.readUInt16LE(local + 26)).toBe(nameLength);
    expect(zip.subarray(local + 30, local + 30 + nameLength).toString("utf8")).toBe(name);
    const start = local + 30 + nameLength + zip.readUInt16LE(local + 28);
    const size = zip.readUInt32LE(cursor + 20);
    expect(zip.readUInt32LE(local + 18)).toBe(size);
    const content = inflateRawSync(zip.subarray(start, start + size));
    expect(content.length).toBe(zip.readUInt32LE(cursor + 24));
    expect(content.length).toBe(zip.readUInt32LE(local + 22));
    expect(crc32(content)).toBe(zip.readUInt32LE(cursor + 16));
    expect(crc32(content)).toBe(zip.readUInt32LE(local + 14));
    entries[name] = content;
    cursor += 46 + nameLength + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  expect(cursor).toBe(end);
  return entries;
}

it("sums only regular files in Loom categories, including root JSON only in the total", async () => {
  const entries = await fixture();
  const sum = (prefix = "") => Object.entries(entries).filter(([name]) => name.startsWith(prefix)).reduce((total, [, content]) => total + content.length, 0);
  expect(await profileStorage(data)).toEqual({ agents: sum("agents/"), projects: sum("projects/"), teams: sum("teams/"),
    sessions: sum("sessions/"), templates: sum("templates/"), total: sum() });
});

it("exports exactly the allowed files, with valid UTF-8 names, DEFLATE data and CRCs", async () => {
  const entries = await fixture(); const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual(entries);
  expect((await fs.readdir(root)).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
});

it("excludes linked top-level folders and JSON files, and refuses a linked root", async () => {
  const outside = join(root, "outside"); await fs.mkdir(outside); await fs.writeFile(join(outside, "private"), "secret");
  await fs.symlink(outside, join(data, "agents")); await fs.symlink(join(outside, "private"), join(data, "settings.json"));
  await fs.mkdir(join(data, "profile.json")); await fs.writeFile(join(data, "profile.json", "private"), "ignored");
  await fs.writeFile(join(data, "teams"), "not a category folder");
  expect((await profileStorage(data)).total).toBe(0);
  const target = join(root, "export.zip"); await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual({});
  const linked = join(root, "linked"); await fs.symlink(outside, linked);
  await expect(profileStorage(linked)).rejects.toMatchObject({ code: "storage" });
  await expect(exportProfileData(linked, target)).rejects.toMatchObject({ code: "storage" });
});

it("handles absent folders and empty data with a valid empty archive", async () => {
  expect(await profileStorage(data)).toEqual({ sessions: 0, agents: 0, projects: 0, teams: 0, templates: 0, total: 0 });
  const target = join(root, "empty.zip"); await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual({});
});

it("does not include its own output when saving in a Loom folder", async () => {
  await put("templates/notes.md", "notes"); const target = join(data, "templates", "export.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual({ "templates/notes.md": Buffer.from("notes") });
  expect(await fs.readdir(join(data, "templates"))).toEqual(["export.zip", "notes.md"]);
});

it.each(["read", "write", "rename"])("leaves no partial output after a %s failure and preserves an existing target", async (kind) => {
  await put("templates/a.md", "a"); const target = join(root, "export.zip");
  await fs.writeFile(target, "previous export");
  if (kind === "rename") vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private failure"));
  else {
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (kind === "read" && args[0] === join(data, "templates/a.md")) vi.spyOn(handle, "readFile").mockRejectedValueOnce(new Error("private failure"));
      if (kind === "write" && args[1] === "wx") vi.spyOn(handle, "writeFile").mockRejectedValueOnce(new Error("private failure"));
      return handle;
    });
  }
  await expect(exportProfileData(data, target)).rejects.toThrow("private failure");
  expect(await fs.readFile(target, "utf8")).toBe("previous export");
  expect(await fs.readdir(root)).toEqual(["data", "export.zip"]);
});

it("uses a local calendar date for the suggested filename", () => {
  const date = new Date(2026, 0, 2, 0, 15);
  const utc = vi.spyOn(date, "toISOString").mockReturnValue("2026-01-01T23:15:00.000Z");
  expect(exportFilename(date)).toBe("loom-export-2026-01-02.zip"); expect(utc).not.toHaveBeenCalled();
  expect(exportFilename(new Date(2026, 10, 9, 23, 59))).toBe("loom-export-2026-11-09.zip");
});

it("cancels without writing or reading data, and exports only to the dialog result", async () => {
  const profile = new ProfileFileStore(data); await profile.initialize();
  const f = ipcFixture({ profile: { profile, root: data } });
  const read = vi.spyOn(fs, "readdir"); const open = vi.spyOn(fs, "open");
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 0, 2, 23, 59));
  expect(await f.invoke("profile:export")).toEqual({ ok: true, value: { canceled: true } });
  expect(open).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled();
  expect(f.dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith(f.window, {
    defaultPath: "loom-export-2026-01-02.zip", filters: [{ name: S.profile.zipArchive, extensions: ["zip"] }],
  });
  await put("templates/notes.md", "notes");
  const target = join(root, "chosen.zip"); f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
  expect(await f.invoke("profile:export")).toEqual({ ok: true, value: { canceled: false } });
  expect(unzip(await fs.readFile(target))).toEqual({ "templates/notes.md": Buffer.from("notes") });
});

it("skips a folder replaced by a symlink after enumeration without reading outside the root", async () => {
  await put("templates/notes.md", "original");
  const outside = join(root, "outside"); await fs.mkdir(outside); await fs.writeFile(join(outside, "notes.md"), "private contents");
  const open = fs.open.bind(fs); const reads: string[] = [];
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[1] === "wx") {
      await fs.rename(join(data, "templates"), join(data, "old-templates"));
      await fs.symlink(outside, join(data, "templates"));
    } else reads.push(String(args[0]));
    return open(...args);
  });
  const target = join(root, "export.zip"); await exportProfileData(data, target);
  expect(reads).toEqual([]); expect(unzip(await fs.readFile(target))).toEqual({});
});

it("reads each source file once during export", async () => {
  const entries = await fixture(); const open = fs.open.bind(fs);
  const reads = new Map<string, number>();
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (args[1] !== "wx") {
      const read = handle.readFile.bind(handle);
      vi.spyOn(handle, "readFile").mockImplementation((...options) => {
        const path = String(args[0]); reads.set(path, (reads.get(path) ?? 0) + 1); return read(...options);
      });
    }
    return handle;
  });
  const target = join(root, "export.zip"); await exportProfileData(data, target);
  expect(reads).toEqual(new Map(Object.keys(entries).map((name) => [join(data, name), 1])));
});
