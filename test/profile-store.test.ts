import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProfileFileStore } from "../src/profile-files.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-profile-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function open(path = root) {
  const store = new ProfileFileStore(path);
  await store.initialize();
  return store;
}

it("loads a missing profile as an empty object and initializes a missing root", async () => {
  const store = await open(join(root, "data"));
  expect(await store.get()).toEqual({});
  expect(store.loadFailed).toBe(false);
  expect(await fs.readdir(join(root, "data"))).toEqual([]);
});

it("round trips normalized fields, merges changes and omits empty names and cleared defaults", async () => {
  const store = await open();
  expect(
    await store.save({
      displayName: "  Ada Lovelace  ",
      defaultAgentId: "ada",
      defaultProjectId: "app",
      extra: true,
      loadFailed: true,
    }),
  ).toEqual({ displayName: "Ada Lovelace", defaultAgentId: "ada", defaultProjectId: "app" });
  expect((await open()).current).toEqual(store.current);
  const result = await store.get();
  result.displayName = "Other";
  expect(store.current.displayName).toBe("Ada Lovelace");
  await store.save({ displayName: " ", defaultAgentId: undefined });
  expect(await store.get()).toEqual({ defaultProjectId: "app" });
  expect(JSON.parse(await fs.readFile(join(root, "profile.json"), "utf8"))).toEqual({
    defaultProjectId: "app",
  });
  await store.save({ displayName: "x".repeat(100) });
  expect((await open()).current.displayName).toHaveLength(100);
});

it.each([
  null,
  [],
  1,
  { displayName: 1 },
  { displayName: "x".repeat(101) },
  { displayName: "Ada\n" },
  { displayName: "\tAda" },
  { displayName: "A\u0000B" },
  { displayName: "A\u009fB" },
  ...["", "../escape", "bad/name", "Upper", "bad--id", "a".repeat(65), null, 1].flatMap((id) => [
    { defaultAgentId: id },
    { defaultProjectId: id },
  ]),
])("rejects invalid input on save and flags it on load: %j", async (input) => {
  const store = await open();
  await expect(store.save(input)).rejects.toMatchObject({ code: "invalid" });
  expect(await fs.readdir(root)).toEqual([]);
  await fs.writeFile(join(root, "profile.json"), JSON.stringify(input));
  const loaded = await open();
  expect(loaded.current).toEqual({});
  expect(loaded.loadFailed).toBe(true);
  expect(await loaded.get()).toEqual({ loadFailed: true });
});

it.each(["broken", "unreadable", "directory", "symlink"])(
  "does not throw on a %s profile",
  async (kind) => {
    const path = join(root, "profile.json");
    if (kind === "directory") await fs.mkdir(path);
    else if (kind === "symlink") {
      await fs.writeFile(join(root, "target"), '{"displayName":"Private"}');
      await fs.symlink(join(root, "target"), path);
    } else {
      await fs.writeFile(path, kind === "broken" ? "not JSON" : "{}");
      if (kind === "unreadable")
        vi.spyOn(fs, "readFile").mockRejectedValueOnce(
          Object.assign(new Error("private failure"), { code: "EACCES" }),
        );
    }
    const store = await open();
    expect(store.current).toEqual({});
    expect(await store.get()).toEqual({ loadFailed: true });
    if (kind === "broken") {
      await store.save({ displayName: "Recovered" });
      expect(await store.get()).toEqual({ displayName: "Recovered" });
    }
    if (kind === "symlink" || kind === "directory")
      await expect(store.save({})).rejects.toMatchObject({ code: "storage" });
    if (kind === "symlink")
      expect(await fs.readFile(join(root, "target"), "utf8")).toBe('{"displayName":"Private"}');
  },
);

it("normalizes fields when loading and cleans only its own interrupted files", async () => {
  await fs.writeFile(join(root, "profile.json"), '{"displayName":"  Ada  ","unknown":true}');
  await fs.writeFile(join(root, ".tmp-profile-old"), "incomplete");
  await fs.writeFile(join(root, ".tmp-settings-old"), "unrelated");
  const store = await open();
  expect(store.current).toEqual({ displayName: "Ada" });
  expect(await fs.readdir(root)).toEqual([".tmp-settings-old", "profile.json"]);
});

it("queues changes and preserves the old file and current value until the atomic rename", async () => {
  const store = await open();
  await store.save({ displayName: "Old" });
  const gate = deferred();
  const rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
    await gate.promise;
    return rename(...args);
  });
  const first = store.save({ displayName: "New" });
  const second = store.save({ defaultAgentId: "ada" });
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  expect(JSON.parse(await fs.readFile(join(root, "profile.json"), "utf8"))).toEqual({
    displayName: "Old",
  });
  expect(store.current).toEqual({ displayName: "Old" });
  gate.resolve();
  await Promise.all([first, second]);
  expect((await open()).current).toEqual({ displayName: "New", defaultAgentId: "ada" });
  expect(await fs.readdir(root)).toEqual(["profile.json"]);
});

it.each(["writeFile", "rename"] as const)(
  "cleans a failed %s without changing the prior profile",
  async (method) => {
    const store = await open();
    await store.save({ displayName: "Old" });
    vi.spyOn(fs, method).mockRejectedValueOnce(new Error("private failure"));
    await expect(store.save({ displayName: "New" })).rejects.toMatchObject({
      code: "storage",
      message: "storage",
    });
    expect(store.current).toEqual({ displayName: "Old" });
    expect((await open()).current).toEqual(store.current);
    expect(await fs.readdir(root)).toEqual(["profile.json"]);
  },
);
