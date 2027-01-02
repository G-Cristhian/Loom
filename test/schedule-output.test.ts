import fs from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createScheduleOutput, notificationBody } from "../src/schedule-output.js";
import * as fileReader from "../src/context-file-reader.js";
import { ScheduleFileStore } from "../src/schedule-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { S, scheduleDateTime } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-output-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const data = join(root, "data");
  const folder = join(root, "project");
  await fs.mkdir(folder);
  const projects = new ProjectFileStore(data, async () => true);
  await projects.initialize();
  const project = await projects.create({ name: "App", type: "code", localPath: folder });
  const schedules = new ScheduleFileStore(data, { projects });
  await schedules.initialize();
  const saved = await schedules.create(
    scheduleInput({ projectId: project.id, output: { file: "notes/log.md", notify: true } }),
  );
  const append = createScheduleOutput(data, projects);
  const reply = { finishedAt: scheduleDate, response: "  First line\n\nSecond line  " };
  return {
    data,
    folder,
    projects,
    project,
    schedules,
    saved,
    append,
    reply,
    target: join(folder, "notes/log.md"),
  };
}
it.each([undefined, "", "Existing content"])(
  "creates parents and appends exact entries to content %j",
  async (existing) => {
    const f = await fixture();
    if (existing !== undefined) {
      await fs.mkdir(join(f.folder, "notes"));
      await fs.writeFile(f.target, existing);
    }
    const open = vi.spyOn(fs, "open");
    await f.append(f.saved, f.reply);
    const entry = `## ${scheduleDateTime(scheduleDate)} · Daily review\n\n${f.reply.response}\n`;
    expect(await fs.readFile(f.target, "utf8")).toBe((existing ? existing + "\n" : "") + entry);
    expect(open).toHaveBeenCalledWith(
      f.target,
      constants.O_APPEND |
        constants.O_CREAT |
        constants.O_WRONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    await f.append(f.saved, { ...f.reply, response: "Again" });
    expect(await fs.readFile(f.target, "utf8")).toBe(
      (existing ? existing + "\n" : "") +
        entry +
        "\n" +
        S.schedules.output.entry(scheduleDate, f.saved.name, "Again"),
    );
  },
);
it("serializes concurrent replies to the same file", async () => {
  const f = await fixture();
  await Promise.all([f.append(f.saved, f.reply), f.append(f.saved, f.reply)]);
  const entry = S.schedules.output.entry(scheduleDate, f.saved.name, f.reply.response);
  expect(await fs.readFile(f.target, "utf8")).toBe(entry + "\n" + entry);
});
it.each(["file link", "parent link", "folder", "data folder", "missing project"])(
  "refuses %s without writing outside the project",
  async (kind) => {
    const f = await fixture();
    const outside = join(root, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(join(outside, "log.md"), "Untouched");
    if (kind === "parent link") await fs.symlink(outside, join(f.folder, "notes"));
    if (kind === "file link" || kind === "folder") {
      await fs.mkdir(join(f.folder, "notes"));
      if (kind === "file link") await fs.symlink(join(outside, "log.md"), f.target);
      else await fs.mkdir(f.target);
    }
    if (kind === "data folder") {
      await f.projects.update(f.project.id, { name: "App", type: "code", localPath: root });
      f.saved.output = { file: "data/protected/log.md" };
    }
    if (kind === "missing project") await fs.rm(f.folder, { recursive: true });
    await expect(f.append(f.saved, f.reply)).rejects.toThrow();
    expect(await fs.readFile(join(outside, "log.md"), "utf8")).toBe("Untouched");
    await expect(fs.stat(join(f.data, "protected"))).rejects.toMatchObject({ code: "ENOENT" });
  },
);
it("refuses nonregular targets before opening them", async () => {
  const f = await fixture();
  await fs.mkdir(join(f.folder, "notes"));
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(f.target, resolve);
  });
  const open = vi.spyOn(fs, "open");
  try {
    await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ code: "invalid" });
    expect(open.mock.calls.some(([path]) => path === f.target)).toBe(false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it("refuses a hard link to a data file without changing either path", async () => {
  const f = await fixture();
  const source = join(f.data, "schedules", f.saved.id, "schedule.json");
  const before = await fs.readFile(source, "utf8");
  await fs.mkdir(join(f.folder, "notes"));
  await fs.link(source, f.target);
  await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readFile(source, "utf8")).toBe(before);
  expect(await fs.readFile(f.target, "utf8")).toBe(before);
});
it.each(["symlink", "file"])(
  "refuses replacement with a different %s during open",
  async (kind) => {
    const f = await fixture();
    await fs.mkdir(join(f.folder, "notes"));
    await fs.writeFile(f.target, "Original");
    const outside = join(root, "outside");
    await fs.writeFile(outside, "Protected");
    const open = fs.open.bind(fs);
    vi.spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
      if (path === f.target) {
        await fs.rename(f.target, join(f.folder, "original"));
        if (kind === "symlink") await fs.symlink(outside, f.target);
        else await fs.writeFile(f.target, "Replacement");
      }
      return open(path, flags, mode);
    });
    await expect(f.append(f.saved, f.reply)).rejects.toThrow();
    expect(await fs.readFile(outside, "utf8")).toBe("Protected");
    expect(await fs.readFile(f.target, "utf8")).toBe(
      kind === "symlink" ? "Protected" : "Replacement",
    );
  },
);
it("rechecks created parents and refuses a link substituted by mkdir", async () => {
  const f = await fixture();
  const outside = join(root, "outside");
  await fs.mkdir(outside);
  const mkdir = fs.mkdir.bind(fs);
  vi.spyOn(fs, "mkdir").mockImplementation((async (path: string, options: unknown) => {
    if (path === join(f.folder, "notes")) {
      await fs.symlink(outside, path);
      return;
    }
    return mkdir(path, options as never);
  }) as typeof fs.mkdir);
  await expect(f.append(f.saved, f.reply)).rejects.toThrow();
  expect(await fs.readdir(outside)).toEqual([]);
});
it("times out the whole operation after five seconds and prevents a delayed lookup from writing", async () => {
  const f = await fixture();
  const pending = deferred<typeof f.project>();
  vi.spyOn(f.projects, "get").mockReturnValueOnce(pending.promise);
  vi.useFakeTimers();
  const write = expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(5_000);
  await write;
  pending.resolve(f.project);
  await vi.advanceTimersByTimeAsync(1);
  vi.useRealTimers();
  expect(await fs.readdir(f.folder)).toEqual([]);
});
it("checks for abort immediately before handing the entry to the file", async () => {
  const f = await fixture();
  await fs.mkdir(join(f.folder, "notes"));
  await fs.writeFile(f.target, "Untouched");
  const controller = new AbortController();
  vi.spyOn(fileReader, "withFileTimeout").mockImplementation((operation) =>
    operation(controller.signal),
  );
  const file = await fs.open(f.target, constants.O_APPEND | constants.O_WRONLY);
  const write = vi.spyOn(file, "write");
  const writeFile = vi.spyOn(file, "writeFile");
  const close = vi.spyOn(file, "close");
  vi.spyOn(fs, "open").mockResolvedValueOnce(file);
  const entry = S.schedules.output.entry;
  vi.spyOn(S.schedules.output, "entry").mockImplementationOnce((...args) => {
    controller.abort();
    return entry(...args);
  });
  await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ name: "AbortError" });
  expect(write).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(await fs.readFile(f.target, "utf8")).toBe("Untouched");
});
it("reports a short write without retrying it", async () => {
  const f = await fixture();
  await fs.mkdir(join(f.folder, "notes"));
  const file = await fs.open(f.target, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY);
  const write = vi.spyOn(file, "write").mockResolvedValueOnce({ bytesWritten: 1, buffer: "x" });
  vi.spyOn(fs, "open").mockResolvedValueOnce(file);
  await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ code: "storage" });
  expect(write).toHaveBeenCalledOnce();
});
it("refuses file output on create and edit without a project local folder", async () => {
  const f = await fixture();
  const remote = await f.projects.create({ name: "Remote", type: "code" });
  for (const projectId of [undefined, remote.id, "deleted"]) {
    const input = scheduleInput({ projectId, output: { file: "notes/log.md" } });
    await expect(f.schedules.create(input)).rejects.toMatchObject({
      code: "invalid",
      field: "output.file",
    });
    await expect(f.schedules.update(f.saved.id, input)).rejects.toMatchObject({
      code: "invalid",
      field: "output.file",
    });
  }
  expect((await f.schedules.get(f.saved.id))?.output).toEqual(f.saved.output);
});
it("round trips output on disk and treats output changes as ordinary edits", async () => {
  const f = await fixture();
  const before = await f.schedules.get(f.saved.id);
  expect(before?.output).toEqual({ file: "notes/log.md", notify: true });
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(before!.updatedAt) + 60_000);
  const updated = await f.schedules.update(
    f.saved.id,
    scheduleInput({ projectId: f.project.id, output: { file: "", notify: false } }),
  );
  expect(updated.createdAt).toBe(before!.createdAt);
  expect(updated.updatedAt).not.toBe(before!.updatedAt);
  const disk = JSON.parse(
    await fs.readFile(join(f.data, "schedules", f.saved.id, "schedule.json"), "utf8"),
  );
  expect(disk).not.toHaveProperty("output");
});
it("uses the first nonempty line for successes, error for failures and a code point safe 100 character cap", () => {
  expect(
    notificationBody({ status: "ran", response: "\n \t\r\n  First   line\t here  \nSecond" }),
  ).toBe("First line here");
  expect(
    notificationBody({ status: "failed", error: "Provider   not connected", response: "Ignore" }),
  ).toBe("Provider not connected");
  expect(notificationBody({ status: "ran", response: "😀".repeat(100) })).toBe("😀".repeat(100));
  const body = notificationBody({ status: "ran", response: "😀".repeat(101) });
  expect(body).toBe("😀".repeat(97) + "...");
  expect(Array.from(body)).toHaveLength(100);
});

it.each(["../outside", "notes\\log.md", ".git/log", "/absolute", "a".repeat(261)])(
  "revalidates unsafe file paths at write time: %j",
  async (file) => {
    const f = await fixture();
    f.saved.output = { file };
    await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({
      code: "invalid",
      field: "output.file",
    });
    expect(await fs.readdir(f.folder)).toEqual([]);
  },
);
it("blocks a project whose canonical folder is Loom's data folder", async () => {
  const f = await fixture();
  const alias = join(root, "alias");
  await fs.symlink(f.data, alias);
  await f.projects.update(f.project.id, { name: "App", type: "code", localPath: alias });
  await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ code: "invalid" });
  await expect(fs.stat(join(f.data, "notes"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("rejects a project that loses its local folder setting before completion", async () => {
  const f = await fixture();
  await f.projects.update(f.project.id, { name: "App", type: "code" });
  await expect(f.append(f.saved, f.reply)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(f.folder)).toEqual([]);
});
