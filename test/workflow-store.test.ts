import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkflowFileStore } from "../src/workflow-files.js";
import { AgentFileStore } from "../src/agent-files.js";
import { ProjectFileStore } from "../src/project-files.js";
import { deferred, draft, fakeKeychain } from "./agent-fixtures.js";
import {
  workflowCondition,
  workflowDate,
  workflowInput,
  workflowStep,
} from "./workflow-fixtures.js";

let root: string;
let store: WorkflowFileStore;
let agents: AgentFileStore;
let projects: ProjectFileStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-workflows-"));
  agents = new AgentFileStore(root, fakeKeychain(), join(root, "home"));
  await agents.initialize();
  await agents.save(draft());
  projects = new ProjectFileStore(root, (id) => agents.has(id));
  await projects.initialize();
  await projects.create({ name: "App", type: "code" });
  store = new WorkflowFileStore(
    root,
    (id) => agents.has(id),
    async (id) => !!(await projects.get(id)),
    () => false,
  );
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});
const folder = (id: string) => join(root, "workflows", id);
const path = (id: string) => join(folder(id), "workflow.json");

it("creates a complete atomic file including its unique id, and lists, gets, updates and deletes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(workflowDate);
  const rename = vi.spyOn(fs, "rename");
  const write = vi.spyOn(fs, "writeFile");
  const input = workflowInput({
    steps: [
      workflowStep({ projectId: "app" }),
      workflowStep({ id: "second", pauseForReview: true }),
    ],
  });
  const saved = await store.create(input);
  expect(saved).toEqual({
    ...input,
    id: "review-workflow",
    createdAt: workflowDate,
    updatedAt: workflowDate,
  });
  expect(JSON.parse(await fs.readFile(path(saved.id), "utf8"))).toEqual(saved);
  expect(await fs.readdir(folder(saved.id))).toEqual(["workflow.json"]);
  expect(write).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), expect.any(String), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), folder(saved.id));
  expect(await store.get(saved.id)).toEqual(saved);
  expect(await store.list()).toEqual([saved]);
  expect(await store.get("missing")).toBeUndefined();
  vi.setSystemTime("2026-12-19T12:00:00.000Z");
  const updated = await store.update(saved.id, {
    ...input,
    name: "Renamed",
    steps: [...input.steps].reverse(),
  });
  expect(updated).toEqual({
    ...saved,
    name: "Renamed",
    steps: [...input.steps].reverse(),
    updatedAt: "2026-12-19T12:00:00.000Z",
  });
  expect(JSON.parse(await fs.readFile(path(saved.id), "utf8"))).toEqual(updated);
  expect(rename).toHaveBeenCalledWith(expect.stringContaining(".tmp-"), path(saved.id));
  await store.delete(saved.id);
  await store.delete(saved.id);
  expect(await store.list()).toEqual([]);
  expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
});
it("uses unique slugs, reserves new, and sorts by creation date then name", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(workflowDate);
  const z = await store.create(workflowInput({ name: "Z" }));
  const a = await store.create(workflowInput({ name: "A" }));
  expect(await store.list()).toEqual([a, z]);
  const another = await store.create(workflowInput({ name: "A" }));
  expect(another.id).toBe("a-2");
  expect(JSON.parse(await fs.readFile(path(another.id), "utf8")).id).toBe("a-2");
  expect((await store.create(workflowInput({ name: "New" }))).id).toBe("new-workflow");
  expect((await store.create(workflowInput({ name: "???" }))).id).toBe("workflow");
});
it("skips corrupt, invalid, unreadable, temporary and reserved folders and normalizes hand edits", async () => {
  const saved = await store.create(workflowInput());
  for (const [id, content] of [
    ["broken", "{"],
    ["invalid", "{}"],
    ["bad-date", JSON.stringify({ ...saved, updatedAt: "bad" })],
    ["new", JSON.stringify(saved)],
    [".tmp-hidden", JSON.stringify(saved)],
  ]) {
    await fs.mkdir(folder(id));
    await fs.writeFile(path(id), content);
  }
  await fs.mkdir(path("unreadable"), { recursive: true });
  await fs.writeFile(
    path(saved.id),
    JSON.stringify({ ...saved, id: "different", name: "  Trimmed  " }),
  );
  const normalized = { ...saved, name: "Trimmed" };
  expect(await store.list()).toEqual([normalized]);
  expect(await store.get(saved.id)).toEqual(normalized);
});
it("rejects new missing references and keeps saved deleted references while editing", async () => {
  const input = workflowInput({ steps: [workflowStep({ projectId: "app" })] });
  const saved = await store.create(input);
  await agents.delete("ada");
  await projects.delete("app");
  expect(await store.get(saved.id)).toEqual(saved);
  expect(await store.list()).toEqual([saved]);
  await expect(store.create(input)).rejects.toMatchObject({ code: "invalid" });
  const update = await store.update(saved.id, { ...input, name: "Still editable" });
  expect(update.name).toBe("Still editable");
  for (const changes of [{ agentId: "missing" }, { projectId: "missing" }]) {
    await expect(
      store.update(
        saved.id,
        workflowInput({ steps: [workflowStep({ projectId: "app", ...changes })] }),
      ),
    ).rejects.toMatchObject({ code: "invalid" });
  }
  await agents.save(draft());
  await expect(store.create(input)).rejects.toMatchObject({ code: "invalid" });
  await store.update(saved.id, workflowInput());
  await expect(store.update(saved.id, input)).rejects.toMatchObject({ code: "invalid" });
});
it.each([undefined, "different", "../invalid", null])(
  "uses the folder id when the stored id is %j",
  async (id) => {
    const saved = await store.create(workflowInput());
    await fs.writeFile(path(saved.id), JSON.stringify({ ...saved, id }));
    expect(await store.get(saved.id)).toEqual(saved);
    expect(await store.list()).toEqual([saved]);
    const updated = await store.update(saved.id, workflowInput({ name: "Edited" }));
    expect(updated.id).toBe(saved.id);
    expect(JSON.parse(await fs.readFile(path(saved.id), "utf8"))).toEqual(updated);
  },
);
it("applies kept reference sets across steps but requires new references to exist", async () => {
  const input = workflowInput({ steps: [workflowStep({ projectId: "app" })] });
  const saved = await store.create(input);
  await agents.delete("ada");
  await projects.delete("app");
  const steps = [
    workflowStep({ id: "replacement", projectId: "app" }),
    workflowStep({ id: "second" }),
  ];
  expect((await store.update(saved.id, workflowInput({ steps }))).steps).toEqual(steps);
});
it("rejects invalid updates without touching the original file", async () => {
  const saved = await store.create(workflowInput());
  const before = await fs.readFile(path(saved.id), "utf8");
  for (const input of [
    null,
    [],
    {},
    workflowInput({ name: "" }),
    workflowInput({ steps: [] }),
    { ...workflowInput(), createdAt: workflowDate },
  ]) {
    await expect(store.create(input)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.update(saved.id, input)).rejects.toMatchObject({ code: "invalid" });
  }
  expect(await fs.readFile(path(saved.id), "utf8")).toBe(before);
  await fs.writeFile(path(saved.id), "{}");
  await expect(store.update(saved.id, workflowInput())).rejects.toMatchObject({ code: "invalid" });
});
it.each([null, "", "../bad", "a/b", "A", "a--b", "x".repeat(65)])(
  "refuses invalid ids %j",
  async (id) => {
    for (const operation of [
      () => store.get(id),
      () => store.update(id, workflowInput()),
      () => store.delete(id),
    ]) {
      await expect(operation()).rejects.toMatchObject({ code: "invalid" });
    }
  },
);
it.each(["workflows", "item", "file"])("refuses symlinks at the %s boundary", async (boundary) => {
  const saved = await store.create(workflowInput());
  const linked =
    boundary === "workflows"
      ? join(root, "workflows")
      : boundary === "item"
        ? folder(saved.id)
        : path(saved.id);
  const target = join(root, "original");
  await fs.rename(linked, target);
  await fs.symlink(target, linked);
  await expect(store.get(saved.id)).rejects.toMatchObject({ code: "storage" });
  await expect(store.update(saved.id, workflowInput())).rejects.toMatchObject({ code: "storage" });
  if (boundary !== "file")
    await expect(store.delete(saved.id)).rejects.toMatchObject({ code: "storage" });
  if (boundary === "workflows")
    await expect(store.list()).rejects.toMatchObject({ code: "storage" });
  else expect(await store.list()).toEqual([]);
  expect(await fs.readlink(linked)).toBe(target);
});
it.each(["write", "rename"])(
  "preserves the original and cleans up after an update %s failure",
  async (kind) => {
    const saved = await store.create(workflowInput());
    const before = await fs.readFile(path(saved.id), "utf8");
    if (kind === "write") {
      const write = fs.writeFile;
      vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
        await write(args[0], "partial");
        throw new Error("Write failed");
      });
    } else vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Rename failed"));
    await expect(store.update(saved.id, workflowInput({ name: "Changed" }))).rejects.toThrow();
    expect(await fs.readFile(path(saved.id), "utf8")).toBe(before);
    expect(await fs.readdir(join(root, "workflows"))).toEqual([saved.id]);
    expect((await store.update(saved.id, workflowInput({ name: "Retry" }))).name).toBe("Retry");
  },
);
it("cleans failed creation and sweeps interrupted files and folders", async () => {
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("Rename failed"));
  await expect(store.create(workflowInput())).rejects.toThrow();
  expect(await fs.readdir(join(root, "workflows"))).toEqual([]);
  const saved = await store.create(workflowInput());
  await fs.writeFile(join(root, "workflows", ".tmp-file"), "partial");
  await fs.mkdir(folder(".tmp-folder"));
  await store.initialize();
  expect(await fs.readdir(join(root, "workflows"))).toEqual([saved.id]);
});
it("queues reads and deletion behind updates", async () => {
  const saved = await store.create(workflowInput());
  const started = deferred();
  const pause = deferred();
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    started.resolve();
    await pause.promise;
    return write(...args);
  });
  const update = store.update(saved.id, workflowInput({ name: "Changed" }));
  await started.promise;
  const list = store.list();
  const remove = store.delete(saved.id);
  pause.resolve();
  expect(await list).toEqual([await update]);
  await remove;
  expect(await store.list()).toEqual([]);
});

it("round trips conditions and rejects a deleted or backward target without changing the saved file", async () => {
  const steps = [
    workflowStep({ id: "one" }),
    workflowStep({
      id: "two",
      condition: workflowCondition({ onMatch: "three", onNoMatch: "two" }),
    }),
    workflowStep({ id: "three" }),
  ];
  const saved = await store.create(workflowInput({ steps }));
  expect((await store.get(saved.id))?.steps).toEqual(steps);
  const original = await fs.readFile(path(saved.id), "utf8");
  for (const reordered of [
    [steps[0], steps[1]],
    [steps[0], steps[2], steps[1]],
  ]) {
    await expect(store.update(saved.id, workflowInput({ steps: reordered }))).rejects.toMatchObject(
      { code: "invalid" },
    );
    expect(await fs.readFile(path(saved.id), "utf8")).toBe(original);
  }
  steps[1].condition = workflowCondition({ mode: "regex", pattern: "^done$" });
  await store.update(saved.id, workflowInput({ steps }));
  expect((await store.list())[0].steps[1].condition).toEqual(steps[1].condition);
});
