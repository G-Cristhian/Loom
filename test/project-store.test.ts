import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectFileStore } from "../src/project-files.js";
import { MAX_PROJECT_AGENTS, PROJECT_FIELDS } from "../src/projects/project.js";
import { ITEM_TYPE_IDS } from "../src/item-types.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
let store: ProjectFileStore;
let existingAgents: Set<string>;
const agentExists = vi.fn(async (id: string) => existingAgents.has(id));
const newStore = () => new ProjectFileStore(root, agentExists);
const invalidIds = [
  undefined,
  null,
  42,
  "../escape",
  "",
  "Uppercase",
  "two--hyphens",
  "-leading",
  "trailing-",
  "a".repeat(65),
];

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-projects-"));
  existingAgents = new Set(["ada", "grace"]);
  agentExists.mockClear();
  store = newStore();
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

const examples = {
  code: {
    fields: {
      description: "Build a tool\nFor teams",
      framework: "TypeScript",
      repoUrl: "any repo text",
      localPath: "",
    },
    context:
      "A code project.\n\n## Description\n\nBuild a tool\nFor teams\n\n## Language or framework\n\nTypeScript\n\n## GitHub repo URL\n\nany repo text",
  },
  academic: {
    fields: {
      course: "History",
      institution: "",
      dueDate: "2024-02-29",
      brief: "Read the chapter",
      canvasUrl: "any course text",
    },
    context:
      "An academic project.\n\n## Course name\n\nHistory\n\n## Due date\n\n2024-02-29\n\n## Assignment brief\n\nRead the chapter\n\n## Canvas URL\n\nany course text",
  },
  research: {
    fields: { question: "How does it work?", description: "", sources: "Paper one\nPaper two" },
    context:
      "A research project.\n\n## Research question\n\nHow does it work?\n\n## Key sources\n\nPaper one\nPaper two",
  },
  writing: {
    fields: { writingType: "blog", audience: "Beginners", description: "" },
    context: "A writing project.\n\n## Writing type\n\nBlog\n\n## Target audience\n\nBeginners",
  },
  other: {
    fields: { description: "Plan a trip" },
    context: "A general project.\n\n## Description\n\nPlan a trip",
  },
};

it.each(ITEM_TYPE_IDS)(
  "creates all four %s outputs with ordered fields, trimming and plain Markdown",
  async (type) => {
    const example = examples[type];
    const saved = await store.create({
      type,
      name: "  Sample project  ",
      ...example.fields,
      additionalContext: "  More context\nSecond line  ",
    });
    const folder = join(root, "projects", saved.id);
    expect(await fs.readdir(folder)).toEqual([
      "agents.json",
      "context.md",
      "project.json",
      "sessions",
    ]);
    const expected = {
      type,
      name: "Sample project",
      createdAt: saved.createdAt,
      ...example.fields,
      additionalContext: "More context\nSecond line",
      agents: [],
      contextFiles: [],
    };
    expect(new Date(saved.createdAt).toISOString()).toBe(saved.createdAt);
    expect(saved).toEqual({ ...expected, id: "sample-project" });
    expect(await fs.readFile(join(folder, "project.json"), "utf8")).toBe(
      JSON.stringify(expected, null, 2) + "\n",
    );
    expect(await fs.readFile(join(folder, "context.md"), "utf8")).toBe(
      `# Sample project\n\n${example.context}\n\n## Additional context\n\nMore context\nSecond line\n`,
    );
    expect(await fs.readFile(join(folder, "agents.json"), "utf8")).toBe("[]\n");
    expect(await fs.readdir(join(folder, "sessions"))).toEqual([]);
    expect(await newStore().list()).toEqual([saved]);
  },
);

it("fills missing optional fields, accepts blank dates and writing types, and skips empty context sections", async () => {
  for (const type of ITEM_TYPE_IDS) {
    const saved = await store.create({ type, name: type });
    expect(
      Object.entries(saved)
        .filter(
          ([key]) => !["id", "type", "name", "createdAt", "agents", "contextFiles"].includes(key),
        )
        .every(([, value]) => value === ""),
    ).toBe(true);
    expect(await fs.readFile(join(root, "projects", saved.id, "context.md"), "utf8")).not.toContain(
      "## ",
    );
  }
});

it.each(["docs", "blog", "report", "other"])(
  "uses the %s writing display label in context",
  async (writingType) => {
    const saved = await store.create({ type: "writing", name: "Draft", writingType });
    const label = { docs: "Docs", blog: "Blog", report: "Report", other: "Other" }[writingType];
    expect(await fs.readFile(join(root, "projects", saved.id, "context.md"), "utf8")).toBe(
      `# Draft\n\nA writing project.\n\n## Writing type\n\n${label}\n`,
    );
  },
);

it("reserves collision suffixes inside the queue for simultaneous saves and across restarts", async () => {
  const input = { type: "other", name: "Same Name!" };
  const saved = await Promise.all([store.create(input), store.create(input), store.create(input)]);
  expect(saved.map((project) => project.id)).toEqual(["same-name", "same-name-2", "same-name-3"]);
  expect((await newStore().create(input)).id).toBe("same-name-4");
  expect(await store.list()).toHaveLength(4);
});

it("uses project as the slug fallback and leaves existing files and broken folders untouched", async () => {
  await fs.writeFile(join(root, "projects", "project"), "Keep this file");
  await fs.mkdir(join(root, "projects", "project-2"));
  expect((await store.create({ type: "other", name: "日本語" })).id).toBe("project-3");
  expect(await fs.readFile(join(root, "projects", "project"), "utf8")).toBe("Keep this file");
});

it.each(["file", "symlink"])(
  "reserves a slug occupied by a %s and saves with the -2 suffix",
  async (kind) => {
    const occupied = join(root, "projects", "taken");
    const target = join(root, "target");
    if (kind === "file") await fs.writeFile(occupied, "Keep this file");
    else await fs.symlink(target, occupied);
    const saved = await store.create({ type: "other", name: "Taken" });
    expect(saved.id).toBe("taken-2");
    expect(await store.list()).toEqual([saved]);
    if (kind === "file") expect(await fs.readFile(occupied, "utf8")).toBe("Keep this file");
    else expect(await fs.readlink(occupied)).toBe(target);
  },
);

it("skips non-slug folders while retaining maximum-length slugs and collision suffixes", async () => {
  const input = { type: "other", name: "a".repeat(100) };
  const first = await store.create(input);
  const second = await store.create(input);
  expect(first.id).toBe("a".repeat(64));
  expect(second.id).toBe("a".repeat(64) + "-2");
  for (const name of [
    "Uppercase",
    "has space",
    "under_score",
    "-leading",
    "trailing-",
    "two--hyphens",
    "newline\n",
    "a".repeat(65),
    "a".repeat(64) + "-word",
  ]) {
    const folder = join(root, "projects", name);
    await fs.mkdir(folder);
    await fs.writeFile(join(folder, "project.json"), JSON.stringify(first));
  }
  expect(await store.list()).toEqual([first, second]);
});

it("lists by creation time then name and skips broken, missing, invalid and temporary entries", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-02T00:00:00.000Z"));
  const z = await store.create({ type: "other", name: "Zebra" });
  const a = await store.create({ type: "other", name: "Apple" });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const first = await store.create({ type: "code", name: "First" });
  for (const [name, content] of Object.entries({
    broken: "{",
    missing: undefined,
    empty: "{}",
    "wrong-type": JSON.stringify({ ...a, type: "unknown" }),
    "no-name": JSON.stringify({ ...a, name: "" }),
    "bad-date": JSON.stringify({ ...a, createdAt: "yesterday" }),
    "noncanonical-date": JSON.stringify({ ...a, createdAt: "2026-01-02T00:00:00Z" }),
    ".tmp-leftover": JSON.stringify(a),
  })) {
    const folder = join(root, "projects", name);
    await fs.mkdir(folder);
    if (content !== undefined) await fs.writeFile(join(folder, "project.json"), content);
  }
  expect(await store.list()).toEqual([first, a, z]);
});

it.each([
  null,
  [],
  "project",
  {},
  { type: "other" },
  { type: "other", name: " \n " },
  { type: "unknown", name: "Name" },
  { type: "__proto__", name: "Name" },
  { type: "other", name: 42 },
  { type: "other", name: "Name", description: {} },
  { type: "other", name: "Name", additionalContext: null },
  { type: "writing", name: "Name", writingType: "novel" },
])("rejects invalid input %j without creating files", async (input) => {
  await expect(store.create(input)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it.each([
  "2025-02-29",
  "2100-02-29",
  "2026-04-31",
  "2026-13-01",
  "2026-00-01",
  "2026-01-00",
  "0000-01-01",
  "2026-1-01",
  "2026-01-01T00:00:00Z",
  "tomorrow",
])("rejects the invalid due date %s", async (dueDate) => {
  await expect(store.create({ type: "academic", name: "Essay", dueDate })).rejects.toMatchObject({
    code: "invalid",
  });
  expect(await store.list()).toEqual([]);
});

it("strips extra and other-type keys, trims every field and ignores renderer metadata", async () => {
  const saved = await store.create({
    type: "code",
    name: "  App  ",
    description: "  Notes  ",
    framework: "  Rust  ",
    localPath: "  not/a/validated/path  ",
    repoUrl: "  any text  ",
    additionalContext: "  More  ",
    dueDate: "invalid",
    course: 42,
    id: "../escape",
    createdAt: "yesterday",
    extra: true,
  });
  expect(saved).toEqual({
    type: "code",
    name: "App",
    description: "Notes",
    framework: "Rust",
    localPath: "not/a/validated/path",
    repoUrl: "any text",
    additionalContext: "More",
    id: "app",
    createdAt: expect.any(String),
    agents: [],
    contextFiles: [],
  });
  const raw = await fs.readFile(join(root, "projects", "app", "project.json"), "utf8");
  expect(JSON.parse(raw)).not.toHaveProperty("id");
  expect(raw).not.toMatch(/dueDate|course|extra|yesterday/);
});

it.each(["name", "framework", "description"] as const)(
  "enforces the %s text limit after trimming",
  async (key) => {
    const text = "x".repeat(PROJECT_FIELDS[key].maxLength);
    const input = { type: "code", name: "Limits", [key]: text };
    expect((await store.create({ ...input, [key]: `  ${text}  ` }))[key]).toBe(text);
    await expect(store.create({ ...input, [key]: text + "x" })).rejects.toMatchObject({
      code: "invalid",
    });
  },
);

it("removes leftover temporary directories on startup without removing saved projects", async () => {
  const saved = await store.create({ type: "code", name: "Keep" });
  const leftover = join(root, "projects", ".tmp-interrupted");
  await fs.mkdir(join(leftover, "sessions"), { recursive: true });
  await fs.writeFile(join(leftover, "project.json"), "partial write");
  const restarted = newStore();
  await restarted.initialize();
  expect(await fs.readdir(join(root, "projects"))).toEqual([saved.id]);
  expect(await restarted.list()).toEqual([saved]);
});

it("removes a leftover temporary file on startup without removing saved projects", async () => {
  const saved = await store.create({ type: "other", name: "Keep" });
  await fs.writeFile(join(root, "projects", ".tmp-interrupted-write"), "partial write");
  const restarted = newStore();
  await restarted.initialize();
  expect(await fs.readdir(join(root, "projects"))).toEqual([saved.id]);
  expect(await restarted.list()).toEqual([saved]);
});

it.each([null, "2026-01-01T00:00:00Z"])(
  "lists and updates a project with a bad updatedAt: %j",
  async (updatedAt) => {
    const saved = await store.create({ type: "other", name: "Keep" });
    await fs.writeFile(
      join(root, "projects", saved.id, "project.json"),
      JSON.stringify({ ...saved, updatedAt }),
    );
    expect(await store.list()).toEqual([saved]);
    const updated = await store.update(saved.id, { type: "other", name: "Changed" });
    expect(updated.updatedAt).toBe(new Date(updated.updatedAt!).toISOString());
    expect(await store.list()).toEqual([updated]);
  },
);

it("cleans a failed write and keeps the write queue usable", async () => {
  const originalWrite = fs.writeFile;
  const originalError = new Error("Disk full");
  const write = vi
    .spyOn(fs, "writeFile")
    .mockImplementationOnce(originalWrite)
    .mockRejectedValueOnce(originalError);
  await expect(store.create({ type: "code", name: "Retry" })).rejects.toBe(originalError);
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
  write.mockRestore();
  expect((await store.create({ type: "code", name: "Retry" })).id).toBe("retry");
});

it("waits for pending file writes before cleaning a failed project", async () => {
  const paused = deferred();
  const started = deferred();
  const originalWrite = fs.writeFile;
  const originalError = new Error("Disk full");
  vi.spyOn(fs, "writeFile")
    .mockImplementationOnce(async (...args) => {
      started.resolve();
      await paused.promise;
      return originalWrite(...args);
    })
    .mockRejectedValueOnce(originalError);
  const remove = vi.spyOn(fs, "rm");
  const saving = store.create({ type: "code", name: "Retry" });
  const result = expect(saving).rejects.toBe(originalError);
  try {
    await started.promise;
    expect(remove).not.toHaveBeenCalled();
  } finally {
    paused.resolve();
  }
  await result;
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it("preserves the original write error when cleanup fails and sweeps the leftover on startup", async () => {
  const originalError = new Error("Disk full");
  vi.spyOn(fs, "writeFile").mockRejectedValueOnce(originalError);
  const remove = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("Cleanup failed"));
  await expect(store.create({ type: "other", name: "Retry" })).rejects.toBe(originalError);
  expect(remove).toHaveBeenCalledOnce();
  expect(await store.list()).toEqual([]);
  await newStore().initialize();
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it("does not publish a project if the final folder rename fails", async () => {
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Rename failed"));
  await expect(store.create({ type: "other", name: "Incomplete" })).rejects.toThrow(
    "Rename failed",
  );
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
  expect(await store.list()).toEqual([]);
});

it("preserves a destination created while the project files were being written", async () => {
  const originalWrite = fs.writeFile;
  const destination = join(root, "projects", "taken");
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    await fs.mkdir(destination);
    return originalWrite(...args);
  });
  await expect(store.create({ type: "other", name: "Taken" })).rejects.toMatchObject({
    code: "storage",
  });
  expect(await fs.readdir(destination)).toEqual([]);
  expect(await fs.readdir(join(root, "projects"))).toEqual(["taken"]);
});

it("skips symlink entries and refuses a linked projects root", async () => {
  const saved = await store.create({ type: "code", name: "Keep" });
  const external = join(root, "external");
  await fs.mkdir(external);
  await fs.writeFile(join(external, "project.json"), JSON.stringify(saved));
  await fs.symlink(external, join(root, "projects", "linked-folder"));
  await fs.mkdir(join(root, "projects", "linked-json"));
  await fs.symlink(
    join(external, "project.json"),
    join(root, "projects", "linked-json", "project.json"),
  );
  expect(await store.list()).toEqual([saved]);
  await fs.rename(join(root, "projects"), join(root, "original"));
  await fs.symlink(external, join(root, "projects"));
  await expect(store.initialize()).rejects.toMatchObject({ code: "storage" });
  await expect(store.create({ type: "code", name: "Stop" })).rejects.toMatchObject({
    code: "storage",
  });
  expect(await fs.readdir(external)).toEqual(["project.json"]);
});

it("updates both files, preserving the folder id, creation date, agent assignments and sessions", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const saved = await store.create({
    type: "writing",
    name: "Draft",
    writingType: "docs",
    description: "Old description",
  });
  const folder = join(root, "projects", saved.id);
  const agents = join(folder, "agents.json");
  const session = join(folder, "sessions", "notes.md");
  await fs.writeFile(agents, '["ada"]\n');
  await fs.writeFile(session, "Keep this session");
  const before = await Promise.all([agents, session].map((path) => fs.stat(path)));
  vi.setSystemTime(new Date("2026-02-01T12:00:00.000Z"));
  const updated = await store.update(saved.id, {
    type: "writing",
    name: "  Renamed  ",
    writingType: "blog",
    audience: "Readers",
    additionalContext: "Line one\nLine two",
    id: "ignored",
    createdAt: "ignored",
    updatedAt: "ignored",
    framework: "ignored",
  });
  expect(updated).toEqual({
    type: "writing",
    name: "Renamed",
    id: saved.id,
    createdAt: saved.createdAt,
    updatedAt: "2026-02-01T12:00:00.000Z",
    writingType: "blog",
    audience: "Readers",
    description: "",
    additionalContext: "Line one\nLine two",
    agents: [],
    contextFiles: [],
  });
  const { id, ...project } = updated;
  expect(await fs.readFile(join(folder, "project.json"), "utf8")).toBe(
    JSON.stringify(project, null, 2) + "\n",
  );
  expect(await fs.readFile(join(folder, "context.md"), "utf8")).toBe(
    "# Renamed\n\nA writing project.\n\n## Writing type\n\nBlog\n\n## Target audience\n\nReaders\n\n## Additional context\n\nLine one\nLine two\n",
  );
  expect(await fs.readFile(agents, "utf8")).toBe('["ada"]\n');
  expect(await fs.readFile(session, "utf8")).toBe("Keep this session");
  const after = await Promise.all([agents, session].map((path) => fs.stat(path)));
  expect(after.map((info) => [info.ino, info.mtimeMs])).toEqual(
    before.map((info) => [info.ino, info.mtimeMs]),
  );
  expect(await fs.readdir(join(root, "projects"))).toEqual([id]);
  expect(await fs.readdir(folder)).toEqual([
    "agents.json",
    "context.md",
    "project.json",
    "sessions",
  ]);
  expect(await newStore().list()).toEqual([updated]);
});

it.each([
  { type: "code", name: "Changed type" },
  { type: "other", name: "" },
  { type: "other", name: "Name", description: 42 },
])("rejects an invalid update without changing the saved project: %j", async (input) => {
  const saved = await store.create({ type: "other", name: "Original" });
  await expect(store.update(saved.id, input)).rejects.toMatchObject({ code: "invalid" });
  expect(await store.list()).toEqual([saved]);
});

it.each(invalidIds)("rejects invalid ids for update and delete: %j", async (id) => {
  await expect(store.update(id, { type: "other", name: "Name" })).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.delete(id)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it("rejects updating a missing project but allows deleting it", async () => {
  await expect(store.update("missing", { type: "other", name: "Name" })).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.delete("missing")).resolves.toBeUndefined();
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it.each(["missing", "malformed", "invalid"])(
  "rejects update when project.json is %s",
  async (kind) => {
    const saved = await store.create({ type: "other", name: "Name" });
    const path = join(root, "projects", saved.id, "project.json");
    if (kind === "missing") await fs.rm(path);
    if (kind === "malformed") await fs.writeFile(path, "{");
    if (kind === "invalid") await fs.writeFile(path, "{}");
    await expect(store.update(saved.id, { type: "other", name: "Changed" })).rejects.toMatchObject({
      code: "invalid",
    });
  },
);

it.each(["directory", "unreadable"])("reports storage when project.json is %s", async (kind) => {
  const saved = await store.create({ type: "other", name: "Name" });
  const path = join(root, "projects", saved.id, "project.json");
  if (kind === "directory") {
    await fs.rm(path);
    await fs.mkdir(path);
  } else {
    vi.spyOn(fs, "readFile").mockRejectedValueOnce(
      Object.assign(new Error("Read failed"), { code: "EACCES" }),
    );
  }
  await expect(store.update(saved.id, { type: "other", name: "Changed" })).rejects.toMatchObject({
    code: "storage",
  });
});

it.each([1, 2])(
  "keeps both original files and cleans partial temp files if update write %i fails",
  async (failedWrite) => {
    const saved = await store.create({ type: "other", name: "Original", description: "Keep" });
    const folder = join(root, "projects", saved.id);
    const snapshot = () =>
      Promise.all(
        ["project.json", "context.md"].map((file) => fs.readFile(join(folder, file), "utf8")),
      );
    const before = await snapshot();
    const originalWrite = fs.writeFile;
    let writes = 0;
    const write = vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
      expect(args[0]).toEqual(
        expect.stringMatching(new RegExp(`^${join(root, "projects")}/\\.tmp-[^/]+$`)),
      );
      if (++writes === failedWrite) {
        await originalWrite(args[0], "Partial write");
        throw new Error("Disk full");
      }
      return originalWrite(...args);
    });
    await expect(store.update(saved.id, { type: "other", name: "Changed" })).rejects.toThrow(
      "Disk full",
    );
    expect(await snapshot()).toEqual(before);
    expect(await fs.readdir(folder)).toEqual([
      "agents.json",
      "context.md",
      "project.json",
      "sessions",
    ]);
    expect(await fs.readdir(root, { recursive: true })).not.toEqual(
      expect.arrayContaining([expect.stringContaining(".tmp-")]),
    );
    expect(await store.list()).toEqual([saved]);
    write.mockRestore();
    expect((await store.update(saved.id, { type: "other", name: "Retry" })).name).toBe("Retry");
  },
);

it("queues reads and deletion behind an update, then removes the whole project folder", async () => {
  const saved = await store.create({ type: "other", name: "Original" });
  await fs.writeFile(join(root, "projects", saved.id, "sessions", "notes.md"), "Session");
  const started = deferred();
  const paused = deferred();
  const originalWrite = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    started.resolve();
    await paused.promise;
    return originalWrite(...args);
  });
  const update = store.update(saved.id, { type: "other", name: "Changed" });
  await started.promise;
  const list = store.list();
  const rename = vi.spyOn(fs, "rename");
  const deleting = store.delete(saved.id);
  expect(rename).not.toHaveBeenCalled();
  paused.resolve();
  expect(await list).toEqual([await update]);
  await deleting;
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it("rejects a symlinked project folder on update and delete without touching its target", async () => {
  const saved = await store.create({ type: "other", name: "Original" });
  const external = join(root, "external");
  const folder = join(root, "projects", saved.id);
  await fs.rename(folder, external);
  await fs.symlink(external, folder);
  await expect(store.update(saved.id, { type: "other", name: "Changed" })).rejects.toMatchObject({
    code: "storage",
  });
  await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "storage" });
  expect(JSON.parse(await fs.readFile(join(external, "project.json"), "utf8")).name).toBe(
    "Original",
  );
  expect(await fs.readlink(folder)).toBe(external);
});

it.each(["project.json", "context.md"])(
  "rejects a linked %s during update and leaves its target intact",
  async (file) => {
    const saved = await store.create({ type: "other", name: "Original" });
    const folder = join(root, "projects", saved.id);
    const target = join(root, "external-file");
    await fs.rename(join(folder, file), target);
    const before = await fs.readFile(target, "utf8");
    await fs.symlink(target, join(folder, file));
    await expect(store.update(saved.id, { type: "other", name: "Changed" })).rejects.toMatchObject({
      code: "storage",
    });
    expect(await fs.readFile(target, "utf8")).toBe(before);
    expect(await fs.readdir(folder)).toEqual([
      "agents.json",
      "context.md",
      "project.json",
      "sessions",
    ]);
  },
);

it("refuses deleting a project id occupied by a regular file", async () => {
  const path = join(root, "projects", "file");
  await fs.writeFile(path, "Keep");
  await expect(store.delete("file")).rejects.toMatchObject({ code: "storage" });
  expect(await fs.readFile(path, "utf8")).toBe("Keep");
});

it("keeps a project when delete cannot rename the folder", async () => {
  const saved = await store.create({ type: "other", name: "Keep" });
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Rename failed"));
  await expect(store.delete(saved.id)).rejects.toThrow("Rename failed");
  expect(await store.list()).toEqual([saved]);
  expect(await fs.readdir(join(root, "projects"))).toEqual([saved.id]);
});

it("hides a deleted project when removal fails and sweeps its temporary folder on startup", async () => {
  const saved = await store.create({ type: "other", name: "Remove" });
  vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("Removal interrupted"));
  await store.delete(saved.id);
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(join(root, "projects"))).toEqual([expect.stringMatching(/^\.tmp-/)]);
  await newStore().initialize();
  expect(await fs.readdir(join(root, "projects"))).toEqual([]);
});

it.each([
  { agents: undefined, expected: [] },
  { agents: null, expected: [] },
  { agents: "ada", expected: [] },
  { agents: {}, expected: [] },
  { agents: [null, 42, {}, "../ada", "Ada", " ada", "two--parts", ""], expected: [] },
  { agents: ["grace", null, "ada", "grace", "../escape", "ada"], expected: ["grace", "ada"] },
  {
    agents: Array.from({ length: MAX_PROJECT_AGENTS + 1 }, (_, i) => `agent-${i}`),
    expected: Array.from({ length: MAX_PROJECT_AGENTS }, (_, i) => `agent-${i}`),
  },
])("loads a project with recovered assignments: $agents", async ({ agents, expected }) => {
  const saved = await store.create({ type: "other", name: "Legacy" });
  const path = join(root, "projects", saved.id, "project.json");
  await fs.writeFile(path, JSON.stringify({ ...saved, agents }));
  const before = await fs.readFile(path, "utf8");
  expect(await newStore().list()).toEqual([{ ...saved, agents: expected }]);
  expect(await fs.readFile(path, "utf8")).toBe(before);
  expect(agentExists).not.toHaveBeenCalled();
});

it("creates projects with empty assignments even when the input supplies agents", async () => {
  const saved = await store.create({ type: "other", name: "Empty assignments", agents: ["ada"] });
  expect(saved.agents).toEqual([]);
  expect(
    JSON.parse(await fs.readFile(join(root, "projects", saved.id, "project.json"), "utf8")).agents,
  ).toEqual([]);
  expect(agentExists).not.toHaveBeenCalled();
});

it("sets agents in order, preserves project fields and other files, and reads project.json only once", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  const saved = await store.create({
    type: "code",
    name: "App",
    description: "Notes",
    framework: "TypeScript",
    additionalContext: "More",
  });
  const folder = join(root, "projects", saved.id);
  const untouched = ["context.md", "agents.json", "sessions/notes.md"];
  await fs.writeFile(join(folder, "context.md"), "Custom context\n");
  await fs.writeFile(join(folder, "agents.json"), "Legacy content\n");
  await fs.writeFile(join(folder, "sessions/notes.md"), "Session notes\n");
  const snapshot = () =>
    Promise.all(
      untouched.map(async (name) => {
        const { ino, mtimeMs } = await fs.stat(join(folder, name));
        return { ino, mtimeMs, text: await fs.readFile(join(folder, name), "utf8") };
      }),
    );
  const before = await snapshot();
  const updatedAt = "2026-02-01T12:00:00.000Z";
  vi.setSystemTime(new Date(updatedAt));
  const read = vi.spyOn(fs, "readFile");
  const updated = await store.setAgents(saved.id, ["grace", "ada"]);
  expect(read).toHaveBeenCalledExactlyOnceWith(join(folder, "project.json"), "utf8");
  expect(updated).toEqual({ ...saved, agents: ["grace", "ada"], updatedAt });
  expect(await snapshot()).toEqual(before);
  const { id, ...project } = updated;
  expect(JSON.parse(await fs.readFile(join(folder, "project.json"), "utf8"))).toEqual(project);
  expect(await newStore().list()).toEqual([updated]);
  expect(await fs.readdir(folder)).toEqual([
    "agents.json",
    "context.md",
    "project.json",
    "sessions",
  ]);
  expect(await fs.readdir(join(root, "projects"))).toEqual([id]);
});

it("allows kept deleted agents, checks new ids only, and rejects readding a deleted agent", async () => {
  const saved = await store.create({ type: "other", name: "Keep" });
  await store.setAgents(saved.id, ["ada"]);
  existingAgents.delete("ada");
  agentExists.mockClear();
  const updated = await store.setAgents(saved.id, ["grace", "ada"]);
  expect(updated.agents).toEqual(["grace", "ada"]);
  expect(agentExists).toHaveBeenCalledExactlyOnceWith("grace");
  const removed = await store.setAgents(saved.id, ["grace"]);
  await expect(store.setAgents(saved.id, ["grace", "ada"])).rejects.toMatchObject({
    code: "invalid",
  });
  await expect(store.setAgents(saved.id, ["grace", "missing"])).rejects.toMatchObject({
    code: "invalid",
  });
  expect(await store.list()).toEqual([removed]);
});

it.each([undefined, [], ["grace"], null, "bad input"].map((agents) => ({ agents })))(
  "ignores assignments from project form input: $agents",
  async ({ agents }) => {
    const saved = await store.create({ type: "other", name: "Keep" });
    await store.setAgents(saved.id, ["grace", "ada"]);
    existingAgents.delete("ada");
    agentExists.mockClear();
    const updated = await store.update(saved.id, { type: "other", name: "Renamed", agents });
    expect(updated.agents).toEqual(["grace", "ada"]);
    expect(await store.list()).toEqual([updated]);
    expect(agentExists).not.toHaveBeenCalled();
  },
);

it.each(
  [
    undefined,
    null,
    {},
    "ada",
    ["ada", "ada"],
    ["../ada"],
    ["Ada"],
    [" ada"],
    ["two--parts"],
    ["-ada"],
    ["ada-"],
    ["a".repeat(65)],
    [null],
    [42],
    [{}],
    Array(1),
    Array.from({ length: MAX_PROJECT_AGENTS + 1 }, (_, i) => `agent-${i}`),
  ].map((ids) => ({ ids })),
)("rejects invalid assignment input before any file access: $ids", async ({ ids }) => {
  const read = vi.spyOn(fs, "readFile");
  const stat = vi.spyOn(fs, "lstat");
  await expect(store.setAgents("missing", ids)).rejects.toMatchObject({ code: "invalid" });
  expect(read).not.toHaveBeenCalled();
  expect(stat).not.toHaveBeenCalled();
  expect(agentExists).not.toHaveBeenCalled();
});

it.each(invalidIds)(
  "rejects an invalid project id before file access when setting agents: %j",
  async (id) => {
    const read = vi.spyOn(fs, "readFile");
    const stat = vi.spyOn(fs, "lstat");
    await expect(store.setAgents(id, [])).rejects.toMatchObject({ code: "invalid" });
    expect(read).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
  },
);

it("accepts exactly 50 agents and clears assignments", async () => {
  const saved = await store.create({ type: "other", name: "Limit" });
  const ids = Array.from({ length: MAX_PROJECT_AGENTS }, (_, i) => `agent-${i}`);
  ids.forEach((id) => existingAgents.add(id));
  expect((await store.setAgents(saved.id, ids)).agents).toEqual(ids);
  expect((await store.setAgents(saved.id, [])).agents).toEqual([]);
});

it.each(["project", "project.json", "malformed", "invalid"])(
  "rejects assignments for a missing or broken %s",
  async (kind) => {
    const saved = await store.create({ type: "other", name: "Missing" });
    const folder = join(root, "projects", saved.id);
    const path = join(folder, "project.json");
    if (kind === "project") await fs.rm(folder, { recursive: true });
    if (kind === "project.json") await fs.rm(path);
    if (kind === "malformed") await fs.writeFile(path, "{");
    if (kind === "invalid") await fs.writeFile(path, "{}");
    await expect(store.setAgents(saved.id, [])).rejects.toMatchObject({ code: "invalid" });
  },
);

it.each(["link", "directory", "unreadable"])(
  "reports storage when assignment project.json is a %s",
  async (kind) => {
    const saved = await store.create({ type: "other", name: "Keep" });
    const path = join(root, "projects", saved.id, "project.json");
    const target = join(root, "original.json");
    const before = await fs.readFile(path, "utf8");
    if (kind === "link") {
      await fs.rename(path, target);
      await fs.symlink(target, path);
    } else if (kind === "directory") {
      await fs.rm(path);
      await fs.mkdir(path);
    } else
      vi.spyOn(fs, "readFile").mockRejectedValueOnce(
        Object.assign(new Error("Read failed"), { code: "EACCES" }),
      );
    await expect(store.setAgents(saved.id, ["ada"])).rejects.toMatchObject({ code: "storage" });
    if (kind === "link") {
      expect(await fs.readFile(target, "utf8")).toBe(before);
      expect(await fs.readlink(path)).toBe(target);
    }
  },
);

it.each(["write", "rename"])(
  "keeps the original and cleans temporary files after an assignment %s failure",
  async (kind) => {
    const saved = await store.create({ type: "other", name: "Keep" });
    const folder = join(root, "projects", saved.id);
    const path = join(folder, "project.json");
    const before = await fs.readFile(path, "utf8");
    const error = new Error("Write failed");
    if (kind === "write") {
      const originalWrite = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
        await originalWrite(args[0], "Partial write");
        throw error;
      });
    } else vi.spyOn(fs, "rename").mockRejectedValueOnce(error);
    await expect(store.setAgents(saved.id, ["ada"])).rejects.toBe(error);
    expect(await fs.readFile(path, "utf8")).toBe(before);
    expect(await fs.readdir(join(root, "projects"))).toEqual([saved.id]);
    expect(await fs.readdir(folder)).toEqual([
      "agents.json",
      "context.md",
      "project.json",
      "sessions",
    ]);
    expect(await store.list()).toEqual([saved]);
    expect((await store.setAgents(saved.id, ["ada"])).agents).toEqual(["ada"]);
  },
);

it("snapshots assignment input before queueing and serializes form edits and lists behind it", async () => {
  const saved = await store.create({ type: "other", name: "Queue" });
  const started = deferred();
  const paused = deferred();
  const originalWrite = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    started.resolve();
    await paused.promise;
    return originalWrite(...args);
  });
  const ids = ["ada"];
  const assigning = store.setAgents(saved.id, ids);
  ids.push("missing");
  await started.promise;
  const invalid = store.setAgents(saved.id, ["ada", "ada"]);
  await expect(invalid).rejects.toMatchObject({ code: "invalid" });
  const editing = store.update(saved.id, { type: "other", name: "Renamed" });
  const list = store.list();
  paused.resolve();
  expect((await assigning).agents).toEqual(["ada"]);
  expect((await editing).agents).toEqual(["ada"]);
  expect(await list).toEqual([await editing]);
});
