import fs, { type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exportFilename, exportProfileData, profileStorage } from "../src/profile-data.js";
import { ProfileFileStore } from "../src/profile-files.js";
import { fakeKeychain, ipcFixture } from "./agent-fixtures.js";
import { S } from "../src/strings.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { scheduleInput, scheduleRun } from "./schedule-fixtures.js";
import { TEMP_PREFIX } from "../src/safe-directory.js";

let root: string;
let data: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-export-"));
  data = join(root, "data");
  await fs.mkdir(data);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

async function put(name: string, content: string | Buffer) {
  const path = join(data, name);
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, content);
}
async function fixture() {
  const entries: Record<string, Buffer> = {
    "agents/ada/agent.json": Buffer.from('{"contextFiles":["/private/notes.txt"]}'),
    "agents/ada/memory/config.json": Buffer.from("{}"),
    "projects/app/project.json": Buffer.from('{"localPath":"/private/project"}'),
    "teams/builders/team.json": Buffer.from("team"),
    "schedules/review/schedule.json": Buffer.from("schedule"),
    "schedules/review/runs/one.json": Buffer.from("run history"),
    "workflows/release/workflow.json": Buffer.from("workflow"),
    "workflows/release/runs/one.json": Buffer.from("workflow run history"),
    "sessions/one/session.json": Buffer.from("conversation"),
    "templates/Résumé.md": Buffer.from("Research this."),
    "templates/empty.md": Buffer.alloc(0),
    "templates/binary.md": Buffer.from([0, 255, 128, 42]),
    "settings.json": Buffer.from('{"theme":"dark"}'),
    "scheduler.json": Buffer.from('{"lastTick":"2026-12-16T12:00:00.000Z"}'),
    "profile.json": Buffer.from('{"displayName":"Ada"}'),
  };
  for (const [name, content] of Object.entries(entries)) await put(name, content);
  for (const name of [
    "Cache/item",
    "Cookies",
    "Local Storage/item",
    "session-workspace/private",
    "other/notes.txt",
  ])
    await put(name, "not Loom data");
  const outside = join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, "secret"), "excluded");
  await fs.symlink(outside, join(data, "agents", "linked-folder"));
  await fs.symlink(join(outside, "secret"), join(data, "templates", "linked-file.md"));
  await fs.symlink(join(outside, "missing"), join(data, "templates", "broken.md"));
  return entries;
}

function unzip(zip: Buffer): Record<string, Buffer> {
  const end = zip.length - 22;
  expect(zip.readUInt32LE(end)).toBe(0x06054b50);
  expect(zip.readUInt16LE(end + 4)).toBe(0);
  expect(zip.readUInt16LE(end + 6)).toBe(0);
  expect(zip.readUInt16LE(end + 8)).toBe(zip.readUInt16LE(end + 10));
  let cursor = zip.readUInt32LE(end + 16);
  const centralStart = cursor;
  let localOffset = 0;
  expect(cursor + zip.readUInt32LE(end + 12)).toBe(end);
  const entries: Record<string, Buffer> = {};
  for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
    expect(zip.readUInt32LE(cursor)).toBe(0x02014b50);
    expect(zip.readUInt16LE(cursor + 8)).toBe(0x800);
    expect(zip.readUInt16LE(cursor + 10)).toBe(8);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    expect(name).not.toMatch(/\\|^\//);
    expect(name.split("/")).not.toContain("..");
    expect(entries).not.toHaveProperty(name);
    const local = zip.readUInt32LE(cursor + 42);
    expect(local).toBe(localOffset);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    expect(zip.readUInt16LE(local + 6)).toBe(0x800);
    expect(zip.readUInt16LE(local + 8)).toBe(8);
    expect(zip.subarray(local + 4, local + 30)).toEqual(zip.subarray(cursor + 6, cursor + 32));
    expect(zip.readUInt16LE(local + 26)).toBe(nameLength);
    expect(zip.subarray(local + 30, local + 30 + nameLength).toString("utf8")).toBe(name);
    const start = local + 30 + nameLength + zip.readUInt16LE(local + 28);
    const size = zip.readUInt32LE(cursor + 20);
    expect(zip.readUInt32LE(local + 18)).toBe(size);
    const compressed = zip.subarray(start, start + size);
    const content = inflateRawSync(compressed);
    expect(compressed).toEqual(deflateRawSync(content));
    expect(content.length).toBe(zip.readUInt32LE(cursor + 24));
    expect(content.length).toBe(zip.readUInt32LE(local + 22));
    expect(crc32(content)).toBe(zip.readUInt32LE(cursor + 16));
    expect(crc32(content)).toBe(zip.readUInt32LE(local + 14));
    entries[name] = content;
    localOffset = start + size;
    cursor += 46 + nameLength + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  expect(cursor).toBe(end);
  expect(localOffset).toBe(centralStart);
  return entries;
}

it("sums only regular files in Loom categories, including root JSON only in the total", async () => {
  const entries = await fixture();
  const sum = (prefix = "") =>
    Object.entries(entries)
      .filter(([name]) => name.startsWith(prefix))
      .reduce((total, [, content]) => total + content.length, 0);
  expect(await profileStorage(data)).toEqual({
    agents: sum("agents/"),
    projects: sum("projects/"),
    teams: sum("teams/"),
    sessions: sum("sessions/"),
    templates: sum("templates/"),
    schedules: sum("schedules/"),
    workflows: sum("workflows/"),
    total: sum(),
  });
});

it("exports exactly the allowed files, with valid UTF-8 names, DEFLATE data and CRCs", async () => {
  const entries = await fixture();
  const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual(entries);
  expect((await fs.readdir(root)).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
});

it("excludes linked top-level folders and JSON files, and refuses a linked root", async () => {
  const outside = join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, "private"), "secret");
  await fs.symlink(outside, join(data, "agents"));
  await fs.symlink(join(outside, "private"), join(data, "settings.json"));
  await fs.mkdir(join(data, "profile.json"));
  await fs.writeFile(join(data, "profile.json", "private"), "ignored");
  await fs.writeFile(join(data, "teams"), "not a category folder");
  expect((await profileStorage(data)).total).toBe(0);
  const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual({});
  const linked = join(root, "linked");
  await fs.symlink(outside, linked);
  await expect(profileStorage(linked)).rejects.toMatchObject({ code: "storage" });
  await expect(exportProfileData(linked, target)).rejects.toMatchObject({ code: "storage" });
});

it("handles absent folders and empty data with a valid empty archive", async () => {
  expect(await profileStorage(data)).toEqual({
    sessions: 0,
    agents: 0,
    projects: 0,
    teams: 0,
    templates: 0,
    schedules: 0,
    workflows: 0,
    total: 0,
  });
  const target = join(root, "empty.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual({});
});

it.each(["", "templates/export.zip", "settings.json"])(
  "rejects the data root or a target inside it: %s",
  async (name) => {
    await put("templates/notes.md", "notes");
    await put("settings.json", '{"theme":"dark"}');
    const before = await profileStorage(data);
    const open = vi.spyOn(fs, "open");
    await expect(exportProfileData(data, join(data, name))).rejects.toMatchObject({
      code: "storage",
    });
    expect(open).not.toHaveBeenCalled();
    expect(await fs.readFile(join(data, "settings.json"), "utf8")).toBe('{"theme":"dark"}');
    expect(await fs.readdir(join(data, "templates"))).toEqual(["notes.md"]);
    expect(await fs.readdir(data)).toEqual(["settings.json", "templates"]);
    expect(await profileStorage(data)).toEqual(before);
  },
);

it.each(["read", "write"])(
  "leaves no partial output after a %s open failure and preserves an existing target",
  async (kind) => {
    await put("templates/a.md", "a");
    const target = join(root, "export.zip");
    await fs.writeFile(target, "previous export");
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      if (
        (kind === "read" && args[0] === join(data, "templates/a.md")) ||
        (kind === "write" && args[1] === "wx")
      ) {
        throw new Error("private failure");
      }
      return open(...args);
    });
    await expect(exportProfileData(data, target)).rejects.toThrow("private failure");
    expect(await fs.readFile(target, "utf8")).toBe("previous export");
    expect(await fs.readdir(root)).toEqual(["data", "export.zip"]);
  },
);

it.each(["partial", "stalled", "failure"])(
  "handles %s writes and closes the output once",
  async (kind) => {
    await put("templates/a.md", "a");
    const target = join(root, "export.zip");
    await fs.writeFile(target, "previous export");
    const open = fs.open.bind(fs);
    const closed = vi.fn();
    const remove = vi.spyOn(fs, "rm");
    vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args);
      if (args[1] !== "wx") return handle;
      let writes = 0;
      const output: Pick<FileHandle, "writev" | "close"> = {
        writev: async (buffers) => {
          if (writes++ && kind === "failure") throw new Error("write failed");
          if (writes > 1 && kind === "stalled") return { bytesWritten: 0, buffers };
          const first = buffers[0];
          const { bytesWritten } = await handle.writev([
            Buffer.from(first.buffer, first.byteOffset, Math.min(first.byteLength, 7)),
          ]);
          return { bytesWritten, buffers };
        },
        close: async () => {
          closed();
          await handle.close();
        },
      };
      return output as FileHandle;
    });
    if (kind === "partial") {
      await exportProfileData(data, target);
      expect(unzip(await fs.readFile(target))).toEqual({ "templates/a.md": Buffer.from("a") });
      expect(remove).not.toHaveBeenCalled();
    } else {
      await expect(exportProfileData(data, target)).rejects.toThrow(
        kind === "stalled" ? "storage" : "write failed",
      );
      expect(await fs.readFile(target, "utf8")).toBe("previous export");
      expect(remove).toHaveBeenCalledOnce();
    }
    expect(closed).toHaveBeenCalledOnce();
    expect(await fs.readdir(root)).toEqual(["data", "export.zip"]);
  },
);

it("does not remove a temporary path when exclusive creation fails", async () => {
  const remove = vi.spyOn(fs, "rm");
  vi.spyOn(fs, "open").mockRejectedValueOnce(
    Object.assign(new Error("already exists"), { code: "EEXIST" }),
  );
  await expect(exportProfileData(data, join(root, "export.zip"))).rejects.toMatchObject({
    code: "EEXIST",
  });
  expect(remove).not.toHaveBeenCalled();
});

it("uses a local calendar date for the suggested filename", () => {
  const date = new Date(2026, 0, 2, 0, 15);
  const utc = vi.spyOn(date, "toISOString").mockReturnValue("2026-01-01T23:15:00.000Z");
  expect(exportFilename(date)).toBe("loom-export-2026-01-02.zip");
  expect(utc).not.toHaveBeenCalled();
  expect(exportFilename(new Date(2026, 10, 9, 23, 59))).toBe("loom-export-2026-11-09.zip");
});

it("cancels without writing or reading data, and exports only to the dialog result", async () => {
  const profile = new ProfileFileStore(data);
  await profile.initialize();
  const f = ipcFixture({ profile: { profile, root: data } });
  const read = vi.spyOn(fs, "readdir");
  const open = vi.spyOn(fs, "open");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 0, 2, 23, 59));
  expect(await f.invoke("profile:export")).toEqual({ ok: true, value: { canceled: true } });
  expect(open).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(f.dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith(f.window, {
    defaultPath: "loom-export-2026-01-02.zip",
    filters: [{ name: S.profile.zipArchive, extensions: ["zip"] }],
    properties: ["showOverwriteConfirmation", "createDirectory"],
  });
  await put("templates/notes.md", "notes");
  const target = join(root, "chosen.zip");
  f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
  expect(await f.invoke("profile:export")).toEqual({ ok: true, value: { canceled: false } });
  expect(unzip(await fs.readFile(target))).toEqual({ "templates/notes.md": Buffer.from("notes") });
});

it("skips a folder replaced by a symlink after enumeration without reading outside the root", async () => {
  await put("templates/notes.md", "original");
  const outside = join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(join(outside, "notes.md"), "private contents");
  const open = fs.open.bind(fs);
  const reads: string[] = [];
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[1] === "wx") {
      await fs.rename(join(data, "templates"), join(data, "old-templates"));
      await fs.symlink(outside, join(data, "templates"));
    } else reads.push(String(args[0]));
    return open(...args);
  });
  const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(reads).toEqual([]);
  expect(unzip(await fs.readFile(target))).toEqual({});
});

it("opens each source file once with nonblocking, no-follow read flags", async () => {
  const entries = await fixture();
  const open = fs.open.bind(fs);
  const reads = new Map<string, number>();
  vi.spyOn(fs, "open").mockImplementation(async (...args) => {
    if (args[1] !== "wx") {
      expect(args[1]).toBe(constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const path = String(args[0]);
      reads.set(path, (reads.get(path) ?? 0) + 1);
    }
    return open(...args);
  });
  const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(reads).toEqual(new Map(Object.keys(entries).map((name) => [join(data, name), 1])));
});

it.each(["storage", "export"])(
  "excludes temporary files and folders at every depth during %s",
  async (operation) => {
    await put("templates/notes.md", "notes");
    for (const name of [
      `templates/${TEMP_PREFIX}partial`,
      `agents/${TEMP_PREFIX}staging/agent.json`,
      `agents/ada/memory/${TEMP_PREFIX}config`,
      `${TEMP_PREFIX}profile-partial`,
      `${TEMP_PREFIX}settings-partial`,
    ]) {
      await put(name, "incomplete data");
    }
    if (operation === "storage") {
      expect(await profileStorage(data)).toEqual({
        sessions: 0,
        agents: 0,
        projects: 0,
        teams: 0,
        templates: 5,
        schedules: 0,
        workflows: 0,
        total: 5,
      });
    } else {
      const target = join(root, "export.zip");
      await exportProfileData(data, target);
      expect(unzip(await fs.readFile(target))).toEqual({
        "templates/notes.md": Buffer.from("notes"),
      });
    }
  },
);

it.each(["storage", "export"])(
  "skips a folder removed before readdir during %s",
  async (operation) => {
    await put("templates/notes.md", "notes");
    await put("settings.json", "{}");
    const folder = join(data, "templates");
    vi.spyOn(fs, "readdir").mockImplementationOnce(async (path) => {
      expect(path).toBe(folder);
      await fs.rm(folder, { recursive: true });
      throw Object.assign(new Error("folder removed"), { code: "ENOENT" });
    });
    if (operation === "storage") {
      expect(await profileStorage(data)).toEqual({
        sessions: 0,
        agents: 0,
        projects: 0,
        teams: 0,
        templates: 0,
        schedules: 0,
        workflows: 0,
        total: 2,
      });
    } else {
      const target = join(root, "export.zip");
      await exportProfileData(data, target);
      expect(unzip(await fs.readFile(target))).toEqual({ "settings.json": Buffer.from("{}") });
    }
  },
);

it("excludes Gemini's home, settings and session history from profile exports", async () => {
  const entries = await fixture();
  await put("gemini-home/loom-system-settings.json", '{"general":{"plan":{"enabled":true}}}');
  await put("gemini-home/tmp/project/chats/session.json", "Private Gemini history");
  const target = join(root, "export.zip");
  await exportProfileData(data, target);
  expect(unzip(await fs.readFile(target))).toEqual(entries);
});

it("exports schedule webhook markers and errors without accessing or including the secret", async () => {
  const keychain = fakeKeychain();
  const schedules = new ScheduleFileStore(data, { keychain });
  await schedules.initialize();
  const secret = "private-webhook-export-test";
  const saved = await schedules.create({
    ...scheduleInput(),
    output: { webhook: { url: "https://example.test/hook", secret } },
  });
  await schedules.writeRun(saved.id, scheduleRun({ webhookError: "HTTP 500" }), saved.createdAt);
  keychain.get.mockClear();
  const target = join(root, "webhooks.zip");
  await exportProfileData(data, target);
  const entries = unzip(await fs.readFile(target));
  expect(Object.keys(entries)).toHaveLength(2);
  const schedule = JSON.parse(entries[`schedules/${saved.id}/schedule.json`].toString("utf8"));
  expect(schedule.output.webhook).toEqual({ url: "https://example.test/hook", secret: "keychain" });
  const contents = Object.values(entries)
    .map((entry) => entry.toString("utf8"))
    .join("\n");
  expect(contents).not.toContain(secret);
  expect(contents).toContain('"webhookError": "HTTP 500"');
  expect(keychain.get).not.toHaveBeenCalled();
});
