import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsFileStore } from "../src/settings-files.js";
import { normalizeSettings } from "../src/settings/settings.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-settings-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function openStore(path = root) {
  const store = new SettingsFileStore(path);
  await store.initialize();
  return store;
}

it.each([
  undefined,
  null,
  [],
  1,
  "bad",
  {},
  { theme: "bad", claudePath: 1, codexPath: null },
  { claudePath: "x".repeat(4097), codexPath: "bad\npath" },
  { claudePath: "bad\u009fpath", codexPath: "" },
])("normalizes bad or missing fields to defaults: %j", (raw) => {
  expect(normalizeSettings(raw)).toEqual({});
});

it("preserves valid fields independently and drops unknown fields", () => {
  expect(
    normalizeSettings({
      theme: "dark",
      claudePath: "/a",
      codexPath: "x".repeat(4096),
      extra: true,
      loadFailed: true,
    }),
  ).toEqual({ theme: "dark", claudePath: "/a", codexPath: "x".repeat(4096) });
  expect(normalizeSettings({ theme: false, codexPath: "/b" })).toEqual({ codexPath: "/b" });
});

it.each([undefined, "not json", "null", '{"theme":false,"extra":1}'])(
  "loads defaults for absent or unusable JSON: %s",
  async (raw) => {
    if (raw !== undefined) await fs.writeFile(join(root, "settings.json"), raw);
    const store = await openStore();
    expect(await store.get()).toEqual({});
    expect(store.loadFailed).toBe(false);
    expect(store.current).toEqual({});
    await store.setTheme("dark");
    expect((await openStore()).current.theme).toBe("dark");
  },
);

it("loads settings once and writes only normalized fields with no renderer metadata", async () => {
  await fs.writeFile(
    join(root, "settings.json"),
    JSON.stringify({ theme: "auto", claudePath: "/missing", extra: "drop" }),
  );
  const store = await openStore();
  expect(await store.get()).toEqual({ theme: "auto", claudePath: "/missing" });
  await store.setTheme("dark");
  expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({
    theme: "dark",
    claudePath: "/missing",
  });
  const snapshot = await store.get();
  snapshot.theme = "light";
  expect(store.current.theme).toBe("dark");
  expect((await openStore()).current.theme).toBe("dark");
});

it("queues atomic writes, preserves the original until rename and updates current only after success", async () => {
  const store = await openStore();
  const executable = join(root, "fixture-cli");
  await fs.writeFile(executable, "fake", { mode: 0o700 });
  await store.setTheme("light");
  const gate = deferred();
  const rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
    await gate.promise;
    return rename(...args);
  });
  const first = store.setTheme("dark");
  const second = store.setCliPath("claude", executable);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({
    theme: "light",
  });
  expect(store.current.theme).toBe("light");
  gate.resolve();
  await Promise.all([first, second]);
  expect(await store.get()).toEqual({ theme: "dark", claudePath: executable });
  expect((await fs.readdir(root)).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
  await store.resetCliPath("claude");
  expect((await store.get()).claudePath).toBeUndefined();
});

it("omits theme when only paths have been saved so migration remains eligible", async () => {
  const store = await openStore();
  await store.resetCliPath("codex");
  expect(await (await openStore()).get()).toEqual({});
  expect(await fs.readFile(join(root, "settings.json"), "utf8")).toBe("{}\n");
});

it.each(["writeFile", "rename"] as const)(
  "sanitizes %s failures and retains the prior value",
  async (method) => {
    const store = await openStore();
    await store.setTheme("dark");
    vi.spyOn(fs, method).mockRejectedValueOnce(new Error("private failure"));
    await expect(store.setTheme("auto")).rejects.toMatchObject({
      code: "storage",
      message: "storage",
    });
    expect(store.current.theme).toBe("dark");
    expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({
      theme: "dark",
    });
    expect(await fs.readdir(root)).toEqual(["settings.json"]);
    await store.setTheme("light");
    expect(store.current.theme).toBe("light");
  },
);

it.each(["EACCES", "directory", "symlink"])(
  "initializes without throwing on %s and refuses every write",
  async (kind) => {
    const path = join(root, "settings.json");
    if (kind === "directory") await fs.mkdir(path);
    else if (kind === "symlink") {
      await fs.writeFile(join(root, "target"), '{"theme":"dark"}');
      await fs.symlink(join(root, "target"), path);
    } else {
      await fs.writeFile(path, '{"theme":"dark"}');
      vi.spyOn(fs, "readFile").mockRejectedValueOnce(
        Object.assign(new Error("private failure"), { code: "EACCES" }),
      );
    }
    const store = await openStore();
    expect(store.loadFailed).toBe(true);
    expect(store.current).toEqual({});
    expect(await store.get()).toEqual({ loadFailed: true });
    const write = vi.spyOn(fs, "writeFile");
    await expect(store.setTheme("dark")).rejects.toMatchObject({ code: "storage" });
    for (const backend of ["claude", "codex"] as const) {
      await expect(store.setCliPath(backend, "/fake/cli")).rejects.toMatchObject({
        code: "storage",
      });
      await expect(store.resetCliPath(backend)).rejects.toMatchObject({ code: "storage" });
    }
    expect(write).not.toHaveBeenCalled();
    if (kind !== "directory") expect(await fs.readFile(path, "utf8")).toBe('{"theme":"dark"}');
  },
);

it("initializes a missing folder and only sweeps its own interrupted writes", async () => {
  const data = join(root, "data");
  const first = await openStore(data);
  expect(await first.get()).toEqual({});
  await first.setTheme("dark");
  await fs.writeFile(join(data, ".tmp-settings-interrupted"), "incomplete");
  await fs.mkdir(join(data, ".tmp-unrelated"));
  expect((await openStore(data)).current.theme).toBe("dark");
  expect(await fs.readdir(data)).toEqual([".tmp-unrelated", "settings.json"]);
  vi.spyOn(fs, "readdir").mockRejectedValueOnce(new Error("cleanup unavailable"));
  expect((await openStore(data)).current.theme).toBe("dark");
});

it.each([undefined, null, 1, "", "bad\npath", "bad\u009fpath", "x".repeat(4097)])(
  "drops an invalid Gemini override %#",
  (geminiPath) => {
    expect(normalizeSettings({ geminiPath, theme: "dark" })).toEqual({ theme: "dark" });
  },
);

it("persists and resets a Gemini override without changing the other settings", async () => {
  const store = await openStore();
  const command = join(root, "fixture.exe");
  await fs.writeFile(command, "fake", { mode: 0o700 });
  await store.setTheme("dark");
  await store.setCliPath("claude", command);
  await store.setCliPath("gemini", command);
  expect((await openStore()).current).toEqual({
    theme: "dark",
    claudePath: command,
    geminiPath: command,
  });
  await store.resetCliPath("gemini");
  expect((await openStore()).current).toEqual({ theme: "dark", claudePath: command });
});
