import fs from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProfileFileStore } from "../src/profile-files.js";
import { ipcFixture } from "./agent-fixtures.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-profile-ipc-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const data = join(root, "data");
  const profile = new ProfileFileStore(data);
  await profile.initialize();
  return { profile, data, ...ipcFixture({ profile: { profile, root: data } }) };
}
const channels = ["profile:get", "profile:save", "profile:storage", "profile:export"];

it("exposes profile and storage through the expected channels", async () => {
  const f = await fixture();
  expect([...f.handlers.keys()]).toEqual(channels);
  expect(await f.invoke("profile:get")).toEqual({ ok: true, value: {} });
  expect(await f.invoke("profile:save", { displayName: " Ada " })).toEqual({
    ok: true,
    value: { displayName: "Ada" },
  });
  expect(await f.invoke("profile:storage")).toMatchObject({
    ok: true,
    value: { agents: 0, sessions: 0, total: expect.any(Number) },
  });
  expect(await f.invoke("profile:save", { defaultAgentId: "../escape" })).toEqual({
    ok: false,
    code: "invalid",
  });
});

it.each(channels)(
  "rejects extra paths, contents, and untrusted senders for %s",
  async (channel) => {
    const f = await fixture();
    const args = channel === "profile:save" ? [{}] : [];
    for (const extra of [
      join(root, "renderer.zip"),
      ["Cookies"],
      { path: join(root, "renderer.zip") },
    ]) {
      expect(await f.invoke(channel, ...args, extra)).toEqual({ ok: false, code: "invalid" });
    }
    if (args.length) expect(await f.invoke(channel)).toEqual({ ok: false, code: "invalid" });
    for (const event of [
      { ...f.event, sender: {} },
      { ...f.event, senderFrame: {} },
    ]) {
      expect(await f.handlers.get(channel)!(event as typeof f.event, ...args)).toEqual({
        ok: false,
        code: "invalid",
      });
    }
    f.contents.isDestroyed.mockReturnValue(true);
    expect(await f.invoke(channel, ...args)).toEqual({ ok: false, code: "invalid" });
    expect(f.dialog.showSaveDialog).not.toHaveBeenCalled();
    expect(await fs.readdir(f.data)).toEqual([]);
  },
);

it.each(["dialog", "missing-path", "rename", "storage"])(
  "sanitizes a %s failure and leaves no partial export",
  async (kind) => {
    const f = await fixture();
    const target = join(root, "export.zip");
    await fs.writeFile(target, "previous export");
    f.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: target });
    if (kind === "dialog")
      f.dialog.showSaveDialog.mockRejectedValueOnce(new Error("private details"));
    else if (kind === "missing-path")
      f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "" });
    else if (kind === "rename")
      vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("private details"));
    else vi.spyOn(fs, "lstat").mockRejectedValueOnce(new Error("private details"));
    expect(await f.invoke(kind === "storage" ? "profile:storage" : "profile:export")).toEqual({
      ok: false,
      code: "storage",
    });
    if (kind === "rename") expect(fs.rename).toHaveBeenCalledOnce();
    expect(await fs.readFile(target, "utf8")).toBe("previous export");
    expect(await fs.readdir(root)).toEqual(["data", "export.zip"]);
    expect(await fs.readdir(f.data)).toEqual([]);
  },
);

it.each(["root", "nested", "loom-file", "relative"])(
  "refuses a dialog target at or inside the data root: %s",
  async (kind) => {
    const f = await fixture();
    await fs.writeFile(join(f.data, "settings.json"), '{"theme":"dark"}');
    await fs.mkdir(join(f.data, "templates"));
    const target =
      kind === "root"
        ? f.data
        : kind === "nested"
          ? join(f.data, "templates", "export.zip")
          : kind === "relative"
            ? relative(process.cwd(), join(f.data, "settings.json"))
            : join(f.data, "settings.json");
    f.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target });
    const open = vi.spyOn(fs, "open");
    expect(await f.invoke("profile:export")).toEqual({ ok: false, code: "storage" });
    expect(open).not.toHaveBeenCalled();
    expect(await fs.readFile(join(f.data, "settings.json"), "utf8")).toBe('{"theme":"dark"}');
    expect(await fs.readdir(root)).toEqual(["data"]);
    expect(await fs.readdir(f.data)).toEqual(["settings.json", "templates"]);
    expect(await fs.readdir(join(f.data, "templates"))).toEqual([]);
  },
);
