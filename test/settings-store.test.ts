import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SettingsFileStore } from "../src/settings-files.js";
import { normalizeSettings } from "../src/settings/settings.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), "loom-settings-")); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const defaults = { theme: "light", themeSaved: false };

it.each([undefined, null, [], 1, "bad", {}, { theme: "bad", claudePath: 1, codexPath: null },
  { claudePath: "x".repeat(4097), codexPath: "bad\npath" }, { claudePath: "bad\u009fpath", codexPath: "" }])(
  "normalizes bad or missing fields to defaults: %j", (raw) => { expect(normalizeSettings(raw)).toEqual(defaults); });

it("preserves valid fields independently and drops unknown fields", () => {
  expect(normalizeSettings({ theme: "dark", claudePath: "/a", codexPath: "x".repeat(4096), extra: true, themeSaved: false }))
    .toEqual({ theme: "dark", themeSaved: true, claudePath: "/a", codexPath: "x".repeat(4096) });
  expect(normalizeSettings({ theme: false, codexPath: "/b" })).toEqual({ ...defaults, codexPath: "/b" });
});

it.each([undefined, "not json", "null", '{"theme":false,"extra":1}'])("loads defaults for absent or unusable JSON: %s", async (raw) => {
  if (raw !== undefined) await fs.writeFile(join(root, "settings.json"), raw);
  const store = new SettingsFileStore(root);
  expect(await store.get()).toEqual(defaults);
  expect(store.current).toEqual(defaults);
  if (raw === undefined) expect(await fs.readdir(root)).toEqual([]);
});

it("loads settings once and writes only normalized fields with no renderer metadata", async () => {
  await fs.writeFile(join(root, "settings.json"), JSON.stringify({ theme: "auto", claudePath: "/missing", extra: "drop" }));
  const store = new SettingsFileStore(root);
  expect(await store.get()).toEqual({ theme: "auto", themeSaved: true, claudePath: "/missing" });
  await store.update({ theme: "dark" });
  expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({ theme: "dark", claudePath: "/missing" });
  const snapshot = await store.get(); snapshot.theme = "light";
  expect(store.current.theme).toBe("dark");
  expect((await new SettingsFileStore(root).get()).theme).toBe("dark");
});

it("queues atomic updates, preserves the original until rename and updates current only after success", async () => {
  const store = new SettingsFileStore(root);
  const executable = join(root, "fixture-cli");
  await fs.writeFile(executable, "fake", { mode: 0o700 });
  await store.update({ theme: "light" });
  const gate = deferred();
  const rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => { await gate.promise; return rename(...args); });
  const first = store.update({ theme: "dark" });
  const second = store.update({ claudePath: executable });
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({ theme: "light" });
  expect(store.current.theme).toBe("light");
  gate.resolve(); await Promise.all([first, second]);
  expect(await store.get()).toEqual({ theme: "dark", themeSaved: true, claudePath: executable });
  expect((await fs.readdir(root)).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
  await store.update({ claudePath: "" });
  expect((await store.get()).claudePath).toBeUndefined();
});

it("keeps migration eligible when only paths have been saved", async () => {
  const store = new SettingsFileStore(root);
  await store.update({ codexPath: "" });
  expect(await new SettingsFileStore(root).get()).toEqual(defaults);
});

it.each([null, [], { theme: "bad" }, { theme: undefined }, { unknown: 1 }, { themeSaved: true },
  { claudePath: "relative" }, { codexPath: 1 }, { claudePath: "x".repeat(4097) }, { codexPath: "/bad\0path" }])(
  "rejects invalid patches without writing: %j", async (patch) => {
    await expect(new SettingsFileStore(root).update(patch)).rejects.toMatchObject({ code: "invalid" });
    expect(await fs.readdir(root)).toEqual([]);
  });

it.each(["writeFile", "rename"] as const)("sanitizes %s failures and retains the prior value", async (method) => {
  const store = new SettingsFileStore(root);
  await store.update({ theme: "dark" });
  vi.spyOn(fs, method).mockRejectedValueOnce(new Error("private failure"));
  await expect(store.update({ theme: "auto" })).rejects.toMatchObject({ code: "storage", message: "storage" });
  expect(store.current.theme).toBe("dark");
  expect(JSON.parse(await fs.readFile(join(root, "settings.json"), "utf8"))).toEqual({ theme: "dark" });
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
  await store.update({ theme: "light" });
  expect(store.current.theme).toBe("light");
});

it("refuses directories and symlinks in place of settings and sanitizes read failures", async () => {
  await fs.mkdir(join(root, "settings.json"));
  await expect(new SettingsFileStore(root).get()).rejects.toMatchObject({ code: "storage" });
  await fs.rmdir(join(root, "settings.json"));
  await fs.writeFile(join(root, "target"), "{}");
  await fs.symlink(join(root, "target"), join(root, "settings.json"));
  await expect(new SettingsFileStore(root).update({ theme: "dark" })).rejects.toMatchObject({ code: "storage" });
  await fs.unlink(join(root, "settings.json"));
  await fs.writeFile(join(root, "settings.json"), "{}");
  vi.spyOn(fs, "readFile").mockRejectedValueOnce(new Error("private failure"));
  await expect(new SettingsFileStore(root).get()).rejects.toMatchObject({ code: "storage" });
});

it("initializes a missing data folder and sweeps interrupted atomic writes on startup", async () => {
  const data = join(root, "data");
  const first = new SettingsFileStore(data);
  expect(await first.get()).toEqual(defaults);
  await first.update({ theme: "dark" });
  await fs.writeFile(join(data, ".tmp-interrupted"), "incomplete");
  expect(await new SettingsFileStore(data).get()).toEqual({ theme: "dark", themeSaved: true });
  expect(await fs.readdir(data)).toEqual(["settings.json"]);
});
